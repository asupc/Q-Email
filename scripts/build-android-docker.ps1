<#
.SYNOPSIS
    使用 Docker 构建 Q-Email Android APK（自动生成随机签名信息并签名校验）
.DESCRIPTION
    优先复用本机已有的 Docker 镜像构建 Android 编译镜像（无需重复拉取 Rust / Node / JDK 基础镜像）：
      - Rust : rust:1-bookworm (本机已有 rustc 1.100.1)
      - Node : swr.cn-north-4.myhuaweicloud.com/ddn-k8s/docker.io/library/node:20-bookworm-slim (本机已有 v20.19.1)
      - JDK  : eclipse-temurin:17-jdk (本机已有 OpenJDK 17.0.21；可通过 -JdkImage 切换为 eclipse-temurin:21-jdk)

    构建时将项目目录以只读方式挂载进容器，在容器内隔离编译，避免污染宿主机的 Windows node_modules 与 target。
    同时自动复用宿主机 ~/.gradle/init.gradle 镜像配置与 gradle-8.13 缓存（如存在）。
    每次构建都会随机生成新的 PKCS12 签名密钥（随机 Alias / 密码 / DN 主体信息），使用 zipalign + apksigner 完成 v1/v2/v3 签名与校验，
    并将签名后的 APK、SHA-256 校验文件、随机 keystore 与签名信息文本/JSON 导出到 release-android/。
.PARAMETER ImageTag
    Android 构建镜像标签，默认 q-email-android-builder:local。
.PARAMETER Targets
    编译目标架构，逗号分隔，可选 aarch64,armv7,i686,x86_64，默认 aarch64。
.PARAMETER SplitPerAbi
    按 ABI 拆分输出多个 APK。
.PARAMETER OutputDir
    输出目录，默认 <项目根目录>\release-android。
.PARAMETER PublishDir
    构建完成后移动已签名 APK 的目标目录，默认 \\192.168.1.71\code。
.PARAMETER PublishFileName
    移动到目标目录后的 APK 文件名，默认 q-mail.apk。
.PARAMETER NoPublish
    跳过构建完成后移动 APK 到 PublishDir。
.PARAMETER KeySize
    随机 RSA 密钥长度，可选 2048 或 4096，默认 2048。
.PARAMETER KeyValidityDays
    证书有效期天数，默认 10000。
.PARAMETER NoSaveKeystore
    不把随机生成的 signing-random.jks 导出到输出目录（仅保留签名信息摘要与已签名 APK）。
.PARAMETER KeepGenAndroid
    将容器内生成的 src-tauri/gen/android 一并导出到输出目录，方便检查或调试。
.PARAMETER RebuildImage
    强制重新构建 Docker 构建镜像。
.PARAMETER Clean
    清理容器工作目录缓存后重新构建。
.PARAMETER CheckOnly
    仅检测本机 Docker 与可复用基础镜像，不执行构建。
.PARAMETER RustImage
    覆盖 Rust 基础镜像（默认本机已有的 rust:1-bookworm）。
.PARAMETER NodeImage
    覆盖 Node 基础镜像（默认本机已有的 swr.cn-north-4.myhuaweicloud.com/ddn-k8s/docker.io/library/node:20-bookworm-slim）。
.PARAMETER JdkImage
    覆盖 JDK 基础镜像（默认本机已有的 eclipse-temurin:17-jdk，也可传 eclipse-temurin:21-jdk）。
.PARAMETER AndroidPlatform
    Android SDK Platform 版本，默认 android-37.0（匹配 Tauri 2.13.1 compileSdk=37）。
.PARAMETER AndroidBuildTools
    Android Build-Tools 版本，默认 36.0.0（匹配 AGP 9.5.2）。
.PARAMETER AndroidNdkVersion
    Android NDK 版本，默认 27.2.12479018。
.PARAMETER NpmRegistry
    可选：自定义 npm 源（例如 https://registry.npmmirror.com）。
.PARAMETER UseCargoMirror
    启用 Cargo 国内镜像（默认 rsproxy.cn）。
.PARAMETER NoHostGradleMirror
    不自动挂载宿主机的 .gradle/init.gradle 与 gradle-8.13 缓存。
.EXAMPLE
    .\scripts\build-android-docker.ps1 -CheckOnly
    .\scripts\build-android-docker.ps1
    .\scripts\build-android-docker.ps1 -Targets "aarch64,armv7" -SplitPerAbi -KeySize 4096
    .\scripts\build-android-docker.ps1 -JdkImage "eclipse-temurin:21-jdk" -UseCargoMirror -NpmRegistry "https://registry.npmmirror.com"
#>

[CmdletBinding()]
param(
    [string]$ImageTag = "q-email-android-builder:local",
    [string]$Targets = "aarch64",
    [switch]$SplitPerAbi,
    [string]$OutputDir = "",
    [string]$PublishDir = "\\192.168.1.71\code",
    [string]$PublishFileName = "q-mail.apk",
    [switch]$NoPublish,
    [ValidateSet(2048, 4096)]
    [int]$KeySize = 2048,
    [int]$KeyValidityDays = 10000,
    [switch]$NoSaveKeystore,
    [switch]$KeepGenAndroid,
    [switch]$RebuildImage,
    [switch]$Clean,
    [switch]$CheckOnly,
    [string]$RustImage = "rust:1-bookworm",
    [string]$NodeImage = "swr.cn-north-4.myhuaweicloud.com/ddn-k8s/docker.io/library/node:20-bookworm-slim",
    [string]$JdkImage = "eclipse-temurin:17-jdk",
    [string]$AndroidPlatform = "android-37.0",
    [string]$AndroidBuildTools = "36.0.0",
    [string]$AndroidNdkVersion = "27.2.12479018",
    [string]$NpmRegistry = "",
    [switch]$UseCargoMirror,
    [switch]$NoHostGradleMirror
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot  = (Resolve-Path (Join-Path $ScriptDir "..")).Path
$Dockerfile = Join-Path $ScriptDir "android\Dockerfile"
$DockerContext = Join-Path $ScriptDir "android"

if (-not $OutputDir) {
    $OutputDir = Join-Path $RepoRoot "release-android"
}

function Write-Banner {
    param([string]$Text)
    Write-Host ""
    Write-Host "============================================================" -ForegroundColor Cyan
    Write-Host "  $Text" -ForegroundColor Cyan
    Write-Host "============================================================" -ForegroundColor Cyan
}

function Test-DockerImageExists {
    param([string]$Name)
    $prev = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        $null = & docker image inspect $Name 2>&1
        return ($LASTEXITCODE -eq 0)
    } finally {
        $ErrorActionPreference = $prev
    }
}

function Resolve-HostGradleHome {
    $candidates = @(
        (Join-Path $env:USERPROFILE ".gradle"),
        "C:\Users\Administrator\.gradle"
    )
    foreach ($dir in $candidates) {
        if ($dir -and (Test-Path $dir)) {
            return $dir
        }
    }
    return $null
}

Write-Banner "Q-Email Android APK Docker 构建（随机签名）"

# 1. 检查 Docker
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw "未找到 docker 命令，请先安装并启动 Docker Desktop。"
}
$dockerVer = docker --version
$serverOs = docker info --format "{{.OSType}}" 2>$null
if ($LASTEXITCODE -ne 0) {
    throw "Docker 守护进程未运行，请先启动 Docker Desktop。"
}
if ($serverOs -ne "linux") {
    throw "当前 Docker 模式为 '$serverOs'，构建 Android APK 需要切换至 Linux containers 模式。"
}
Write-Host "  [OK] Docker       : $dockerVer ($serverOs containers)" -ForegroundColor Green

# 2. 检查本机可复用基础镜像
foreach ($img in @(
    @{ Label = "Rust 镜像"; Name = $RustImage },
    @{ Label = "Node 镜像"; Name = $NodeImage },
    @{ Label = "JDK  镜像"; Name = $JdkImage }
)) {
    if (Test-DockerImageExists $img.Name) {
        Write-Host "  [OK] $($img.Label)    : $($img.Name) (本机已存在，直接复用)" -ForegroundColor Green
    } else {
        Write-Host "  [WARN] $($img.Label)  : $($img.Name) (本机未找到，构建时将尝试拉取)" -ForegroundColor Yellow
    }
}

# 3. 检查构建镜像与宿主机 Gradle 缓存
$builderExists = Test-DockerImageExists $ImageTag
if ($builderExists) {
    Write-Host "  [OK] 构建镜像     : $ImageTag (已就绪)" -ForegroundColor Green
} else {
    Write-Host "  [INFO] 构建镜像   : $ImageTag (尚未创建，将基于上述本地镜像构建)" -ForegroundColor Cyan
}

$hostGradleHome = Resolve-HostGradleHome
$hostInitGradle = $null
$hostGradleDists = $null
if ($hostGradleHome -and (-not $NoHostGradleMirror)) {
    $initCandidate = Join-Path $hostGradleHome "init.gradle"
    $distsCandidate = Join-Path $hostGradleHome "wrapper\dists"
    if (Test-Path $initCandidate) {
        $hostInitGradle = $initCandidate
        Write-Host "  [OK] Gradle 镜像  : $hostInitGradle" -ForegroundColor Green
    }
    if (Test-Path $distsCandidate) {
        $hostGradleDists = $distsCandidate
        Write-Host "  [OK] Gradle 缓存  : $hostGradleDists" -ForegroundColor Green
    }
}

if (-not $NoPublish -and $PublishDir) {
    if (Test-Path $PublishDir) {
        Write-Host "  [OK] 发布目录     : $PublishDir (目标文件: $PublishFileName)" -ForegroundColor Green
    } else {
        Write-Host "  [WARN] 发布目录   : $PublishDir (当前不可访问，构建后移动可能失败)" -ForegroundColor Yellow
    }
}

if ($CheckOnly) {
    Write-Host ""
    Write-Host "环境检查完成（-CheckOnly 模式，未执行构建）。" -ForegroundColor Green
    exit 0
}

# 4. 确保输出目录存在
New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
$OutputDir = (Resolve-Path $OutputDir).Path

# 5. 构建/复用 Android Docker 构建镜像
if ($RebuildImage -or (-not $builderExists)) {
    Write-Banner "构建 Android Docker 镜像: $ImageTag"

    $targetList = @()
    foreach ($t in ($Targets -split ",")) {
        switch ($t.Trim()) {
            "aarch64" { $targetList += "aarch64-linux-android" }
            "armv7"   { $targetList += "armv7-linux-androideabi" }
            "i686"    { $targetList += "i686-linux-android" }
            "x86_64"  { $targetList += "x86_64-linux-android" }
            ""        { }
            default   { throw "不支持的 Android 目标架构: $t（可选: aarch64, armv7, i686, x86_64）" }
        }
    }
    if ($targetList.Count -eq 0) {
        throw "未指定有效的 -Targets 参数。"
    }
    $rustTargetsArg = ($targetList | Select-Object -Unique) -join " "

    $dockerBuildArgs = @(
        "build",
        "-f", $Dockerfile,
        "-t", $ImageTag,
        "--build-arg", "RUST_IMAGE=$RustImage",
        "--build-arg", "NODE_IMAGE=$NodeImage",
        "--build-arg", "JDK_IMAGE=$JdkImage",
        "--build-arg", "ANDROID_PLATFORM=$AndroidPlatform",
        "--build-arg", "ANDROID_BUILD_TOOLS=$AndroidBuildTools",
        "--build-arg", "ANDROID_NDK_VERSION=$AndroidNdkVersion",
        "--build-arg", "RUST_ANDROID_TARGETS=$rustTargetsArg",
        $DockerContext
    )
    Write-Host "执行: docker $($dockerBuildArgs -join ' ')" -ForegroundColor DarkGray
    & docker @dockerBuildArgs
    if ($LASTEXITCODE -ne 0) {
        throw "Docker 构建镜像失败（退出码: $LASTEXITCODE）。"
    }
}

# 6. 运行容器执行构建 + 随机签名
Write-Banner "在容器内构建并签名 Android APK"

$runArgs = @(
    "run", "--rm",
    "-v", "${RepoRoot}:/src:ro",
    "-v", "${OutputDir}:/out",
    "-v", "q-email-android-build:/build",
    "-v", "q-email-android-cargo:/usr/local/cargo/registry",
    "-v", "q-email-android-cargo-git:/usr/local/cargo/git",
    "-v", "q-email-android-gradle:/root/.gradle",
    "-v", "q-email-android-npm:/root/.npm",
    "-e", "ANDROID_TARGETS=$Targets",
    "-e", "SPLIT_PER_ABI=$($SplitPerAbi.IsPresent.ToString().ToLower())",
    "-e", "KEY_SIZE=$KeySize",
    "-e", "KEY_VALIDITY_DAYS=$KeyValidityDays",
    "-e", "SAVE_KEYSTORE=$(((-not $NoSaveKeystore.IsPresent)).ToString().ToLower())",
    "-e", "KEEP_GEN_ANDROID=$($KeepGenAndroid.IsPresent.ToString().ToLower())",
    "-e", "CLEAN_BUILD=$($Clean.IsPresent.ToString().ToLower())",
    "-e", "USE_CARGO_MIRROR=$($UseCargoMirror.IsPresent.ToString().ToLower())"
)

if ($NpmRegistry) {
    $runArgs += @("-e", "NPM_REGISTRY=$NpmRegistry")
}

if ($hostInitGradle) {
    $runArgs += @("-v", "${hostInitGradle}:/cache/gradle-init/init.gradle:ro")
}
if ($hostGradleDists) {
    $runArgs += @("-v", "${hostGradleDists}:/cache/gradle-dists:ro")
}

$runArgs += $ImageTag

Write-Host "输出目录: $OutputDir" -ForegroundColor Cyan
Write-Host "目标架构: $Targets (SplitPerAbi: $($SplitPerAbi.IsPresent), KeySize: RSA-$KeySize)" -ForegroundColor Cyan
Write-Host ""

$existingRunDirs = @()
if (Test-Path $OutputDir) {
    $existingRunDirs = @(Get-ChildItem -Path $OutputDir -Directory | Select-Object -ExpandProperty Name)
}

& docker @runArgs
if ($LASTEXITCODE -ne 0) {
    throw "容器内 APK 构建或签名失败（退出码: $LASTEXITCODE）。"
}

if (-not $NoPublish -and $PublishDir) {
    $newRunDir = Get-ChildItem -Path $OutputDir -Directory |
        Where-Object { $existingRunDirs -notcontains $_.Name } |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1
    if (-not $newRunDir) {
        $newRunDir = Get-ChildItem -Path $OutputDir -Directory |
            Sort-Object LastWriteTime -Descending |
            Select-Object -First 1
    }
    if (-not $newRunDir) {
        throw "未在 $OutputDir 下找到本次构建输出目录。"
    }

    $signedApks = @(Get-ChildItem -Path $newRunDir.FullName -File -Filter "*-signed.apk" | Sort-Object Name)
    if ($signedApks.Count -eq 0) {
        throw "未在 $($newRunDir.FullName) 下找到已签名的 *-signed.apk 文件。"
    }

    if (-not (Test-Path $PublishDir)) {
        throw "目标发布目录不可访问: $PublishDir（APK 仍保留在 $($newRunDir.FullName)）"
    }

    Write-Banner "移动已签名 APK 到发布目录"
    if ($signedApks.Count -eq 1) {
        $srcApk = $signedApks[0].FullName
        $destApk = Join-Path $PublishDir $PublishFileName
        Move-Item -Path $srcApk -Destination $destApk -Force
        Write-Host "  [OK] 已移动: $srcApk" -ForegroundColor Green
        Write-Host "           -> $destApk" -ForegroundColor Green
    } else {
        Write-Host "  [WARN] 检测到 $($signedApks.Count) 个 APK（SplitPerAbi 模式），按架构追加前缀避免覆盖。" -ForegroundColor Yellow
        $stem = [System.IO.Path]::GetFileNameWithoutExtension($PublishFileName)
        $ext  = [System.IO.Path]::GetExtension($PublishFileName)
        foreach ($apk in $signedApks) {
            $suffix = $apk.BaseName -replace '^q-email-[^-]+-', '' -replace '-signed$', ''
            $destApk = Join-Path $PublishDir "${stem}-${suffix}${ext}"
            Move-Item -Path $apk.FullName -Destination $destApk -Force
            Write-Host "  [OK] 已移动: $($apk.FullName)" -ForegroundColor Green
            Write-Host "           -> $destApk" -ForegroundColor Green
        }
    }
}

Write-Banner "完成！签名信息与辅助文件保留在: $OutputDir"

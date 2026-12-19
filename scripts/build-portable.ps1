<#
.SYNOPSIS
    Q-Email Windows 便携版 (.exe) 一键环境检测与构建脚本
.DESCRIPTION
    自动检测 Windows 构建依赖（Node.js / npm / Rust / Cargo / MSVC C++ Build Tools / WebView2 / 磁盘空间），
    执行核心库单元测试与前端编译，最终产出免安装的绿色便携版单文件 .exe、便携目录及 .zip 压缩包。
.PARAMETER CheckOnly
    仅执行环境检测，不进行构建。
.PARAMETER SkipTests
    跳过 Rust 核心库单元测试以加快构建。
.PARAMETER Clean
    构建前清理旧的 dist 与 release-portable 输出目录。
.PARAMETER NoZip
    仅输出便携 .exe 与便携目录，不生成 .zip 压缩包。
.PARAMETER Standalone
    构建包含本地 SQLite / IMAP / SMTP 引擎的独立版（默认仅构建连接服务端的纯客户端）。
.EXAMPLE
    .\scripts\build-portable.ps1
    .\scripts\build-portable.ps1 -CheckOnly
    .\scripts\build-portable.ps1 -Standalone
    .\scripts\build-portable.ps1 -SkipTests -Clean
#>

[CmdletBinding()]
param(
    [switch]$CheckOnly,
    [switch]$SkipTests,
    [switch]$Clean,
    [switch]$NoZip,
    [switch]$Standalone
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$StartTime = Get-Date
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot  = (Resolve-Path (Join-Path $ScriptDir "..")).Path

$Errors = New-Object System.Collections.Generic.List[string]
$Warnings = New-Object System.Collections.Generic.List[string]

function Write-Banner {
    param([string]$Text)
    Write-Host ""
    Write-Host "============================================================" -ForegroundColor Cyan
    Write-Host "  $Text" -ForegroundColor Cyan
    Write-Host "============================================================" -ForegroundColor Cyan
}

function Write-Ok {
    param([string]$Label, [string]$Detail)
    Write-Host "  [OK]   " -ForegroundColor Green -NoNewline
    Write-Host "$Label" -ForegroundColor White -NoNewline
    if ($Detail) { Write-Host " — $Detail" -ForegroundColor DarkGray } else { Write-Host "" }
}

function Write-WarnItem {
    param([string]$Label, [string]$Detail)
    Write-Host "  [WARN] " -ForegroundColor Yellow -NoNewline
    Write-Host "$Label" -ForegroundColor White -NoNewline
    if ($Detail) { Write-Host " — $Detail" -ForegroundColor Yellow } else { Write-Host "" }
    $Warnings.Add("$Label : $Detail")
}

function Write-FailItem {
    param([string]$Label, [string]$Detail, [string]$FixHint)
    Write-Host "  [FAIL] " -ForegroundColor Red -NoNewline
    Write-Host "$Label" -ForegroundColor White -NoNewline
    if ($Detail) { Write-Host " — $Detail" -ForegroundColor Red } else { Write-Host "" }
    if ($FixHint) {
        Write-Host "         修复建议: $FixHint" -ForegroundColor Gray
    }
    $Errors.Add("$Label ($Detail)")
}

function Test-CommandExists {
    param([string]$Name)
    return $null -ne (Get-Command $Name -ErrorAction SilentlyContinue)
}

function Get-WebView2Version {
    $regPaths = @(
        "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
        "HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
        "HKCU:\Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
    )
    foreach ($p in $regPaths) {
        if (Test-Path $p) {
            try {
                $pv = (Get-ItemProperty -Path $p -ErrorAction Stop).pv
                if ($pv -and $pv -ne "0.0.0.0") { return $pv }
            } catch {}
        }
    }
    return $null
}

function Find-MsvcToolchain {
    $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
    if (Test-Path $vswhere) {
        $installPath = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2>$null
        if ($installPath) {
            return "Visual Studio / Build Tools ($installPath)"
        }
    }
    if (Test-CommandExists "link.exe") {
        return "PATH 中已检测到 link.exe"
    }
    return $null
}

# ============================================================
# 第一步：环境检测
# ============================================================
Write-Banner "步骤 1/4 · Windows 构建环境检测"

# 1.1 系统与架构
$isWindowsHost = ($env:OS -eq "Windows_NT") -or ($PSVersionTable.Platform -eq "Win32NT")
if (-not $isWindowsHost) {
    Write-FailItem "操作系统" "当前非 Windows 环境" "请在 Windows 10/11 (x64/ARM64) 上运行此脚本以编译原生 .exe"
} else {
    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "x64" }
    $osCaption = (Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue).Caption
    Write-Ok "操作系统" "$osCaption ($arch)"
}

# 1.2 磁盘剩余空间（建议 >= 2 GB）
try {
    $driveLetter = (Split-Path -Qualifier $RepoRoot).TrimEnd(":")
    $drive = Get-PSDrive -Name $driveLetter -ErrorAction Stop
    $freeGB = [math]::Round($drive.Free / 1GB, 2)
    if ($freeGB -lt 2.0) {
        Write-WarnItem "磁盘空间" "${driveLetter}: 盘剩余 ${freeGB} GB（建议至少 2 GB 用于 Rust 编译缓存）"
    } else {
        Write-Ok "磁盘空间" "${driveLetter}: 盘剩余 ${freeGB} GB"
    }
} catch {
    Write-WarnItem "磁盘空间" "无法读取剩余空间，将继续执行"
}

# 1.3 项目结构完整性
$requiredFiles = @(
    "package.json",
    "src-tauri\tauri.conf.json",
    "src-tauri\Cargo.toml",
    "crates\q-email-core\Cargo.toml"
)
$missingFiles = @()
foreach ($rel in $requiredFiles) {
    if (-not (Test-Path (Join-Path $RepoRoot $rel))) { $missingFiles += $rel }
}
if ($missingFiles.Count -gt 0) {
    Write-FailItem "项目目录" "缺少关键文件: $($missingFiles -join ', ')" "请确认脚本位于 Q-Email 仓库根目录下的 scripts\ 中"
} else {
    Write-Ok "项目目录" $RepoRoot
}

# 1.4 Node.js (>= 18) & npm
if (Test-CommandExists "node") {
    $nodeVerRaw = (& node -v).Trim()
    $nodeMajor = [int](($nodeVerRaw.TrimStart("v").Split("."))[0])
    if ($nodeMajor -lt 18) {
        Write-FailItem "Node.js" "当前版本 $nodeVerRaw，要求 >= v18.0.0" "执行: winget install OpenJS.NodeJS.LTS"
    } else {
        Write-Ok "Node.js" $nodeVerRaw
    }
} else {
    Write-FailItem "Node.js" "未安装或未加入 PATH" "执行: winget install OpenJS.NodeJS.LTS"
}

if (Test-CommandExists "npm") {
    $npmVer = (& npm -v).Trim()
    Write-Ok "npm" "v$npmVer"
} else {
    Write-FailItem "npm" "未找到 npm 命令" "重新安装 Node.js LTS 并重启终端"
}

# 1.5 Rust / Cargo / MSVC Target
if ((Test-CommandExists "rustc") -and (Test-CommandExists "cargo")) {
    $rustcVer = (& rustc --version).Trim()
    $cargoVer = (& cargo --version).Trim()
    Write-Ok "Rust 工具链" "$rustcVer | $cargoVer"

    if (Test-CommandExists "rustup") {
        $installedTargets = (& rustup target list --installed) -join " "
        $expectedTarget = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "aarch64-pc-windows-msvc" } else { "x86_64-pc-windows-msvc" }
        if ($installedTargets -notmatch [regex]::Escape($expectedTarget)) {
            Write-WarnItem "Rust MSVC Target" "未检测到 $expectedTarget，将尝试自动添加"
            & rustup target add $expectedTarget
        } else {
            Write-Ok "Rust Target" $expectedTarget
        }
    }
} else {
    Write-FailItem "Rust / Cargo" "未安装或未加入 PATH" "执行: winget install Rustlang.Rustup （安装后重启终端）"
}

# 1.6 Visual Studio C++ Build Tools (MSVC Linker)
$msvcInfo = Find-MsvcToolchain
if ($msvcInfo) {
    Write-Ok "MSVC C++ 构建工具" $msvcInfo
} else {
    Write-FailItem "MSVC C++ 构建工具" "未检测到 Visual Studio C++ Build Tools / Windows SDK" "执行: winget install Microsoft.VisualStudio.2022.BuildTools 并勾选「使用 C++ 的桌面开发」"
}

# 1.7 Microsoft Edge WebView2 Runtime
$wv2Ver = Get-WebView2Version
if ($wv2Ver) {
    Write-Ok "WebView2 Runtime" "v$wv2Ver"
} else {
    Write-WarnItem "WebView2 Runtime" "本机未检测到 Evergreen WebView2（Windows 11 默认内置；若需在本机运行，请安装 https://developer.microsoft.com/microsoft-edge/webview2/ ）"
}

if ($Errors.Count -gt 0) {
    Write-Host ""
    Write-Host "环境检测未通过，共发现 $($Errors.Count) 项阻塞问题，请按上方提示修复后重试。" -ForegroundColor Red
    exit 1
}

if ($CheckOnly) {
    Write-Host ""
    Write-Host "环境检测全部通过（仅检测模式，未执行构建）。" -ForegroundColor Green
    exit 0
}

# ============================================================
# 第二步：依赖安装与测试校验
# ============================================================
Push-Location $RepoRoot
try {
    Write-Banner "步骤 2/4 · 前端依赖与核心库校验"

    if ($Clean) {
        Write-Host "  正在清理旧构建目录 (dist, release-portable)..." -ForegroundColor Yellow
        if (Test-Path "dist") { Remove-Item -Recurse -Force "dist" }
        if (Test-Path "release-portable") { Remove-Item -Recurse -Force "release-portable" }
    }

    if (-not (Test-Path "node_modules")) {
        Write-Host "  未检测到 node_modules，正在安装前端依赖..." -ForegroundColor Cyan
        if (Test-Path "package-lock.json") {
            & npm ci
        } else {
            & npm install
        }
        if ($LASTEXITCODE -ne 0) { throw "前端依赖安装失败 (exit $LASTEXITCODE)" }
    } else {
        Write-Ok "前端依赖" "node_modules 已就绪"
    }

    if ($Standalone -and (-not $SkipTests)) {
        Write-Host "  正在运行 Rust 核心库单元测试 (crates/q-email-core)..." -ForegroundColor Cyan
        & cargo test --manifest-path crates/q-email-core/Cargo.toml
        if ($LASTEXITCODE -ne 0) { throw "Rust 核心库单元测试失败 (exit $LASTEXITCODE)" }
        Write-Ok "单元测试" "crates/q-email-core 全部通过"
    } elseif (-not $Standalone) {
        Write-Ok "构建模式" "纯客户端模式（默认，不包含本地数据库与 IMAP/SMTP 引擎）"
    } else {
        Write-WarnItem "单元测试" "已按 -SkipTests 参数跳过"
    }

    # ============================================================
    # 第三步：构建便携版 .exe（跳过 NSIS/MSI 安装包）
    # ============================================================
    Write-Banner "步骤 3/4 · 编译前端与原生便携版 .exe"

    if ($Standalone) {
        Write-Host "  执行 Tauri 独立版构建 (npx tauri build --no-bundle --features local-engine)..." -ForegroundColor Cyan
        & npx tauri build --no-bundle -- --features local-engine
    } else {
        Write-Host "  执行 Tauri 纯客户端构建 (npx tauri build --no-bundle)..." -ForegroundColor Cyan
        & npx tauri build --no-bundle
    }
    if ($LASTEXITCODE -ne 0) { throw "Tauri 构建失败 (exit $LASTEXITCODE)" }

    $tauriConf = Get-Content "src-tauri\tauri.conf.json" -Raw | ConvertFrom-Json
    $productName = if ($tauriConf.productName) { $tauriConf.productName } else { "Q-Email" }
    $version     = if ($tauriConf.version) { $tauriConf.version } else { "0.1.0" }
    $archTag     = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "x64" }

    # 查找编译产物 .exe（兼容 package.name 与 productName）
    $candidateExes = @(
        (Join-Path $RepoRoot "src-tauri\target\release\q-email.exe"),
        (Join-Path $RepoRoot "src-tauri\target\release\$productName.exe")
    )
    $builtExe = $candidateExes | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $builtExe) {
        throw "未在 src-tauri\target\release\ 中找到生成的 .exe 可执行文件"
    }

    # ============================================================
    # 第四步：整理便携目录、压缩包与校验码
    # ============================================================
    Write-Banner "步骤 4/4 · 生成绿色便携版产物与 SHA-256 校验"

    $outRoot      = Join-Path $RepoRoot "release-portable"
    $modeTag      = if ($Standalone) { "standalone" } else { "client" }
    $baseName     = "$productName-v$version-$modeTag-$archTag"
    $singleExeOut = Join-Path $outRoot "$baseName.exe"
    $portableDir  = Join-Path $outRoot $baseName
    $zipOut       = Join-Path $outRoot "$baseName.zip"
    $shaFile      = Join-Path $outRoot "SHA256SUMS.txt"

    New-Item -ItemType Directory -Force -Path $outRoot | Out-Null
    if (Test-Path $portableDir) { Remove-Item -Recurse -Force $portableDir }
    New-Item -ItemType Directory -Force -Path $portableDir | Out-Null

    # 1) 单文件直接运行版 .exe
    Copy-Item -Path $builtExe -Destination $singleExeOut -Force

    # 2) 自包含便携目录
    Copy-Item -Path $builtExe -Destination (Join-Path $portableDir "$productName.exe") -Force
    if ($Standalone) {
        Set-Content -Path (Join-Path $portableDir "portable.flag") -Value "portable=true" -Encoding UTF8
        $readmeContent = @"
$productName v$version ($archTag) 绿色独立版使用说明
====================================================

1. 直接双击 $productName.exe 即可启动，无需安装。
2. 当前目录包含 portable.flag 文件时，邮件数据库将自动保存在本目录的 data\q-email.db 中，
   方便随 U 盘或同步盘整体迁移；删除 portable.flag 则改用系统 AppData 目录。
3. 邮箱授权码与 OAuth 令牌默认由 Windows 凭据管理器加密隔离存储。
4. 运行环境要求：Windows 10 / 11 且已安装 Microsoft Edge WebView2 Runtime（Win11 默认自带）。
"@
    } else {
        $readmeContent = @"
$productName v$version ($archTag) 纯客户端使用说明
====================================================

1. 直接双击 $productName.exe 即可启动，无需安装。
2. 默认为纯客户端模式：所有账号、邮件、规则与附件数据均存储在 Q-Email 服务端，
   首次启动需填写服务端地址（HTTPS/HTTP）并登录管理员账号后使用。
3. 客户端默认开启本地离线缓存（IndexedDB），可在登录/连接弹窗中随时开关或清空；
   断网或无法连接服务端时，可自动或手动以只读方式离线查看已缓存的邮件与附件。
4. 运行环境要求：Windows 10 / 11 且已安装 Microsoft Edge WebView2 Runtime（Win11 默认自带）。
"@
    }
    Set-Content -Path (Join-Path $portableDir "使用说明.txt") -Value $readmeContent -Encoding UTF8

    # 3) 生成便携 ZIP 压缩包
    if (-not $NoZip) {
        if (Test-Path $zipOut) { Remove-Item -Force $zipOut }
        Compress-Archive -Path (Join-Path $portableDir "*") -DestinationPath $zipOut -CompressionLevel Optimal
    }

    # 4) 生成 SHA-256 校验值
    $hashLines = @()
    $exeHash = (Get-FileHash -Path $singleExeOut -Algorithm SHA256).Hash.ToLower()
    $hashLines += "$exeHash  $baseName.exe"
    if ((-not $NoZip) -and (Test-Path $zipOut)) {
        $zipHash = (Get-FileHash -Path $zipOut -Algorithm SHA256).Hash.ToLower()
        $hashLines += "$zipHash  $baseName.zip"
    }
    Set-Content -Path $shaFile -Value $hashLines -Encoding UTF8

    $exeSizeMB = [math]::Round((Get-Item $singleExeOut).Length / 1MB, 2)
    $elapsed   = [math]::Round(((Get-Date) - $StartTime).TotalSeconds, 1)

    Write-Banner "构建完成（耗时 ${elapsed}s）"
    Write-Ok "单文件 EXE    " "$singleExeOut (${exeSizeMB} MB)"
    Write-Ok "便携目录      " "$portableDir ($(if ($Standalone) { '独立版，内置 portable.flag' } else { '纯客户端模式' }))"
    if ((-not $NoZip) -and (Test-Path $zipOut)) {
        $zipSizeMB = [math]::Round((Get-Item $zipOut).Length / 1MB, 2)
        Write-Ok "便携 ZIP 包   " "$zipOut (${zipSizeMB} MB)"
    }
    Write-Ok "SHA-256 校验  " $shaFile
    Write-Host ""
}
finally {
    Pop-Location
}

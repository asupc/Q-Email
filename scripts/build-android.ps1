param(
    [switch]$CheckOnly,
    [switch]$DebugBuild
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $ProjectRoot

Write-Host "=== Q-Email Android APK 构建环境检查 ===" -ForegroundColor Cyan

# 1. 检查 Node / Java / Rust
foreach ($cmd in @("node", "npm", "cargo", "rustup", "java")) {
    if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) {
        throw "未找到命令: $cmd，请先安装并加入 PATH。"
    }
}

# 2. 检查 ANDROID_HOME 与 NDK_HOME
if (-not $env:ANDROID_HOME) {
    $defaultSdk = Join-Path $env:LOCALAPPDATA "Android\Sdk"
    if (Test-Path $defaultSdk) {
        $env:ANDROID_HOME = $defaultSdk
        Write-Host "自动检测到 ANDROID_HOME = $env:ANDROID_HOME" -ForegroundColor Green
    } else {
        throw "未设置 ANDROID_HOME 环境变量，请先安装 Android Studio / Android SDK。"
    }
}

if (-not $env:NDK_HOME) {
    $ndkRoot = Join-Path $env:ANDROID_HOME "ndk"
    if (Test-Path $ndkRoot) {
        $latestNdk = Get-ChildItem $ndkRoot -Directory | Sort-Object Name -Descending | Select-Object -First 1
        if ($latestNdk) {
            $env:NDK_HOME = $latestNdk.FullName
            Write-Host "自动检测到 NDK_HOME = $env:NDK_HOME" -ForegroundColor Green
        }
    }
    if (-not $env:NDK_HOME) {
        throw "未找到 Android NDK，请在 Android Studio SDK Manager 中安装 NDK (Side by side) 并设置 NDK_HOME。"
    }
}

# 3. 检查 Rust Android 编译目标
$installedTargets = rustup target list --installed
$target = "aarch64-linux-android"
if ($installedTargets -notcontains $target) {
    Write-Host "正在安装 Rust 目标: $target ..." -ForegroundColor Yellow
    rustup target add $target
}

Write-Host "环境检查通过！" -ForegroundColor Green
if ($CheckOnly) { exit 0 }

# 4. 初始化 Tauri Android 工程（首次）
if (-not (Test-Path (Join-Path $ProjectRoot "src-tauri\gen\android"))) {
    Write-Host "首次运行，正在初始化 Tauri Android 工程..." -ForegroundColor Cyan
    npx tauri android init
}

# 5. 构建前端与 Android APK (aarch64)
Write-Host "正在构建前端资源..." -ForegroundColor Cyan
npm run build

$buildArgs = @("tauri", "android", "build", "--apk", "--target", "aarch64")
if ($DebugBuild) {
    $buildArgs += "--debug"
}
Write-Host "正在编译 Android APK (arm64-v8a)..." -ForegroundColor Cyan
npx @buildArgs

$apkDir = Join-Path $ProjectRoot "src-tauri\gen\android\app\build\outputs\apk"
Write-Host "构建完成！APK 输出目录: $apkDir" -ForegroundColor Green

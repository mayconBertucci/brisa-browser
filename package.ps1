param(
    [switch]$Offline,
    [switch]$SkipBuild,
    [string]$Compiler = (Join-Path $PSScriptRoot '.toolchain/inno/compiler/ISCC.exe'),
    [string]$CodeSigningThumbprint,
    [string]$SignTool = 'signtool.exe'
)

$ErrorActionPreference = 'Stop'

function Sign-BrisaFile([string]$Path) {
    & $SignTool sign /sha1 $CodeSigningThumbprint /fd SHA256 /tr 'https://timestamp.digicert.com' /td SHA256 $Path
    if ($LASTEXITCODE -ne 0) { throw "Falha ao assinar $Path." }
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Thumbprint -ne $CodeSigningThumbprint) {
        throw "A assinatura de $Path não foi validada."
    }
}

Push-Location -LiteralPath $PSScriptRoot
try {
    if (!(Test-Path -LiteralPath $Compiler)) {
        $command = Get-Command ISCC.exe -ErrorAction SilentlyContinue
        if (!$command) { throw 'Instale o Inno Setup 6 e indique o caminho do ISCC.exe com -Compiler.' }
        $Compiler = $command.Source
    }
    $bootstrapper = '.toolchain/webview2/MicrosoftEdgeWebview2Setup.exe'
    if (!(Test-Path -LiteralPath $bootstrapper)) {
        if ($Offline) { throw 'O bootstrapper do WebView2 está ausente do cache.' }
        New-Item -ItemType Directory -Path '.toolchain/webview2' -Force | Out-Null
        Invoke-WebRequest -UseBasicParsing -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile "$bootstrapper.part"
        Move-Item -LiteralPath "$bootstrapper.part" -Destination $bootstrapper -Force
    }
    $signature = Get-AuthenticodeSignature -LiteralPath $bootstrapper
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notlike '*Microsoft Corporation*') {
        throw 'O bootstrapper do WebView2 não passou na verificação de assinatura.'
    }

    if (!$SkipBuild) {
        $buildFlags = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', './build.ps1', '-Translation')
        if ($Offline) { $buildFlags += '-Offline' }
        & powershell.exe @buildFlags
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
    $projectVersion = [regex]::Match((Get-Content -LiteralPath 'Cargo.toml' -Raw), '(?m)^version = "([^"]+)"').Groups[1].Value
    if ($projectVersion -notmatch '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*) -LiteralPath 'target/release/brisa.exe').VersionInfo
    Write-Host "Cargo.toml version: [$projectVersion]"
    Write-Host "Executable ProductVersion: [$($binaryVersion.ProductVersion)]"
    Write-Host "Executable FileVersion: [$($binaryVersion.FileVersion)]"
    Write-Host "Executable ProductName: [$($binaryVersion.ProductName)]"
    if ($binaryVersion.ProductVersion -ne $projectVersion) {
        throw "Versão do executável divergente. Cargo.toml=[$projectVersion]; ProductVersion=[$($binaryVersion.ProductVersion)]; FileVersion=[$($binaryVersion.FileVersion)]."
    }
    $reader = [System.IO.BinaryReader]::new([System.IO.File]::OpenRead((Resolve-Path -LiteralPath 'target/release/brisa.exe').Path))
    try {
        $reader.BaseStream.Position = 0x3c
        $reader.BaseStream.Position = $reader.ReadUInt32()
        if ($reader.ReadUInt32() -ne 0x4550 -or $reader.ReadUInt16() -ne 0x8664) {
            throw 'O executável do Brisa não é um PE x64.'
        }
    } finally {
        $reader.Dispose()
    }
    if ($CodeSigningThumbprint) {
        $CodeSigningThumbprint = $CodeSigningThumbprint -replace '\s', ''
        if ($CodeSigningThumbprint -notmatch '^[a-fA-F0-9]{40}$') { throw 'Informe a impressão digital do certificado de assinatura de código.' }
        Sign-BrisaFile 'target/release/brisa.exe'
    }

    $output = 'target/distribution'
    $notices = Join-Path $output 'notices'
    New-Item -ItemType Directory -Path $notices -Force | Out-Null
    Copy-Item -LiteralPath 'installer/TERCEIROS.md','installer/LICENCAS-TRADUCAO-MARKDOWN.txt' -Destination $notices -Force
    Copy-Item -LiteralPath 'vendor/hls.js/LICENSE' -Destination (Join-Path $notices 'hls.js-LICENSE.txt') -Force
    Copy-Item -LiteralPath 'vendor/mpegts.js/LICENSE' -Destination (Join-Path $notices 'mpegts.js-LICENSE.txt') -Force
    Copy-Item -LiteralPath 'vendor/dash.js/LICENSE.md' -Destination (Join-Path $notices 'dash.js-LICENSE.md') -Force
    Copy-Item -LiteralPath 'vendor/dash.js/THIRD-PARTY.txt' -Destination (Join-Path $notices 'dash.js-THIRD-PARTY.txt') -Force
    Copy-Item -LiteralPath 'vendor/windows-webview/license-mit','vendor/windows-webview/license-apache-2.0' -Destination $notices -Force
    $sdk = Get-ChildItem -LiteralPath '.toolchain/webview2' -Filter '*1.0.4370.26.nupkg' -File | Select-Object -First 1
    if (!$sdk) {
        if ($Offline) { throw 'O pacote do SDK WebView2 está ausente do cache.' }
        $destination = '.toolchain/webview2/microsoft.web.webview2.1.0.4370.26.nupkg'
        $uri = 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4370.26/microsoft.web.webview2.1.0.4370.26.nupkg'
        Invoke-WebRequest -UseBasicParsing -Uri $uri -OutFile $destination
        $sdk = Get-Item -LiteralPath $destination
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [System.IO.Compression.ZipFile]::OpenRead($sdk.FullName)
    try {
        foreach ($file in 'LICENSE.txt','NOTICE.txt') {
            $entry = $archive.GetEntry($file)
            $licensePath = Join-Path (Resolve-Path -LiteralPath $notices).Path "WebView2-$file"
            [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $licensePath, $true)
        }
    } finally {
        $archive.Dispose()
    }

    $installer = "Brisa-$projectVersion-Windows-x64.exe"
    $installerPath = Join-Path $output $installer
    if (Test-Path -LiteralPath $installerPath) {
        Remove-Item -LiteralPath $installerPath -Force
    }
    $previousBrisaVersion = $env:BRISA_VERSION
    try {
        $env:BRISA_VERSION = $projectVersion
        & $Compiler './installer/brisa.iss'
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } finally {
        if ($null -eq $previousBrisaVersion) {
            Remove-Item Env:BRISA_VERSION -ErrorAction SilentlyContinue
        } else {
            $env:BRISA_VERSION = $previousBrisaVersion
        }
    }
    if (!(Test-Path -LiteralPath $installerPath -PathType Leaf)) {
        throw "O Inno Setup não gerou o instalador esperado: $installerPath"
    }
    $installerInfo = (Get-Item -LiteralPath $installerPath).VersionInfo
    $installerVersion = "$($installerInfo.FileMajorPart).$($installerInfo.FileMinorPart).$($installerInfo.FileBuildPart).$($installerInfo.FilePrivatePart)"
    if ($installerVersion -ne "$projectVersion.0") {
        throw "Versão do instalador divergente: $installerVersion (esperada: $projectVersion.0)"
    }
    Write-Host "Installer FileVersion: [$installerVersion]"
    if ($CodeSigningThumbprint) { Sign-BrisaFile $installerPath }
    $latestInstaller = 'Brisa-Windows-x64.exe'
    Copy-Item -LiteralPath (Join-Path $output $installer) -Destination (Join-Path $output $latestInstaller) -Force
    $hash = (Get-FileHash -LiteralPath (Join-Path $output $installer) -Algorithm SHA256).Hash.ToLowerInvariant()
    @("$hash  $installer", "$hash  $latestInstaller") | Set-Content -LiteralPath (Join-Path $output 'SHA256SUMS.txt') -Encoding ASCII
    $kit = Join-Path (Resolve-Path -LiteralPath $output).Path "Brisa-$projectVersion-GitHub-Pages.zip"
    $temporaryKit = "$kit.part"
    if (Test-Path -LiteralPath $temporaryKit) { Remove-Item -LiteralPath $temporaryKit }
    $archive = [System.IO.Compression.ZipFile]::Open($temporaryKit, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        $files = [ordered]@{
            'docs/.nojekyll' = 'docs/.nojekyll'
            'docs/brisa.ico' = 'docs/brisa.ico'
            'docs/brisa.png' = 'docs/brisa.png'
            'docs/download.js' = 'docs/download.js'
            'docs/styles.css' = 'docs/styles.css'
            'PUBLICAR.md' = 'installer/PUBLICAR.md'
            "release/$installer" = (Join-Path $output $installer)
            "release/$latestInstaller" = (Join-Path $output $latestInstaller)
            'release/SHA256SUMS.txt' = (Join-Path $output 'SHA256SUMS.txt')
        }
        foreach ($report in Get-ChildItem -LiteralPath 'docs' -Filter 'benchmark-*.json' -File) {
            $benchmark = "docs/$($report.Name)"
            $files[$benchmark] = $benchmark
        }
        foreach ($file in $files.GetEnumerator()) {
            [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $archive, (Resolve-Path -LiteralPath $file.Value).Path, $file.Key
            )
        }
        foreach ($page in 'index.html', 'es.html', 'en.html') {
            $entry = $archive.CreateEntry("docs/$page")
            $writer = [System.IO.StreamWriter]::new($entry.Open(), [System.Text.UTF8Encoding]::new($false))
            try {
                $writer.Write((Get-Content -LiteralPath "docs/$page" -Raw -Encoding UTF8).Replace('../target/distribution/', '../release/'))
            } finally {
                $writer.Dispose()
            }
        }
    } finally {
        $archive.Dispose()
    }
    Move-Item -LiteralPath $temporaryKit -Destination $kit -Force
    Get-Item -LiteralPath (Join-Path $output $installer), (Join-Path $output $latestInstaller), $kit
} finally {
    Pop-Location
}
) {
        throw 'A versão do Cargo.toml deve conter três componentes numéricos.'
    }
    $binaryVersion = (Get-Item -LiteralPath 'target/release/brisa.exe').VersionInfo
    Write-Host "Cargo.toml version: [$projectVersion]"
    Write-Host "Executable ProductVersion: [$($binaryVersion.ProductVersion)]"
    Write-Host "Executable FileVersion: [$($binaryVersion.FileVersion)]"
    Write-Host "Executable ProductName: [$($binaryVersion.ProductName)]"
    if ($binaryVersion.ProductVersion -ne $projectVersion) {
        throw "Versão do executável divergente. Cargo.toml=[$projectVersion]; ProductVersion=[$($binaryVersion.ProductVersion)]; FileVersion=[$($binaryVersion.FileVersion)]."
    }
    if ($CodeSigningThumbprint) {
        $CodeSigningThumbprint = $CodeSigningThumbprint -replace '\s', ''
        if ($CodeSigningThumbprint -notmatch '^[a-fA-F0-9]{40}$') { throw 'Informe a impressão digital do certificado de assinatura de código.' }
        Sign-BrisaFile 'target/release/brisa.exe'
    }

    $output = 'target/distribution'
    $notices = Join-Path $output 'notices'
    New-Item -ItemType Directory -Path $notices -Force | Out-Null
    Copy-Item -LiteralPath 'installer/TERCEIROS.md','installer/LICENCAS-TRADUCAO-MARKDOWN.txt' -Destination $notices -Force
    Copy-Item -LiteralPath 'vendor/hls.js/LICENSE' -Destination (Join-Path $notices 'hls.js-LICENSE.txt') -Force
    Copy-Item -LiteralPath 'vendor/mpegts.js/LICENSE' -Destination (Join-Path $notices 'mpegts.js-LICENSE.txt') -Force
    Copy-Item -LiteralPath 'vendor/dash.js/LICENSE.md' -Destination (Join-Path $notices 'dash.js-LICENSE.md') -Force
    Copy-Item -LiteralPath 'vendor/dash.js/THIRD-PARTY.txt' -Destination (Join-Path $notices 'dash.js-THIRD-PARTY.txt') -Force
    Copy-Item -LiteralPath 'vendor/windows-webview/license-mit','vendor/windows-webview/license-apache-2.0' -Destination $notices -Force
    $sdk = Get-ChildItem -LiteralPath '.toolchain/webview2' -Filter '*1.0.4370.26.nupkg' -File | Select-Object -First 1
    if (!$sdk) {
        if ($Offline) { throw 'O pacote do SDK WebView2 está ausente do cache.' }
        $destination = '.toolchain/webview2/microsoft.web.webview2.1.0.4370.26.nupkg'
        $uri = 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4370.26/microsoft.web.webview2.1.0.4370.26.nupkg'
        Invoke-WebRequest -UseBasicParsing -Uri $uri -OutFile $destination
        $sdk = Get-Item -LiteralPath $destination
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [System.IO.Compression.ZipFile]::OpenRead($sdk.FullName)
    try {
        foreach ($file in 'LICENSE.txt','NOTICE.txt') {
            $entry = $archive.GetEntry($file)
            $licensePath = Join-Path (Resolve-Path -LiteralPath $notices).Path "WebView2-$file"
            [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $licensePath, $true)
        }
    } finally {
        $archive.Dispose()
    }

    $previousBrisaVersion = $env:BRISA_VERSION
    try {
        $env:BRISA_VERSION = $projectVersion
        & $Compiler './installer/brisa.iss'
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } finally {
        if ($null -eq $previousBrisaVersion) {
            Remove-Item Env:BRISA_VERSION -ErrorAction SilentlyContinue
        } else {
            $env:BRISA_VERSION = $previousBrisaVersion
        }
    }
    $installer = "Brisa-$projectVersion-Windows-x64.exe"
    if ($CodeSigningThumbprint) { Sign-BrisaFile (Join-Path $output $installer) }
    $latestInstaller = 'Brisa-Windows-x64.exe'
    Copy-Item -LiteralPath (Join-Path $output $installer) -Destination (Join-Path $output $latestInstaller) -Force
    $hash = (Get-FileHash -LiteralPath (Join-Path $output $installer) -Algorithm SHA256).Hash.ToLowerInvariant()
    @("$hash  $installer", "$hash  $latestInstaller") | Set-Content -LiteralPath (Join-Path $output 'SHA256SUMS.txt') -Encoding ASCII
    $kit = Join-Path (Resolve-Path -LiteralPath $output).Path "Brisa-$projectVersion-GitHub-Pages.zip"
    $temporaryKit = "$kit.part"
    if (Test-Path -LiteralPath $temporaryKit) { Remove-Item -LiteralPath $temporaryKit }
    $archive = [System.IO.Compression.ZipFile]::Open($temporaryKit, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        $files = [ordered]@{
            'docs/.nojekyll' = 'docs/.nojekyll'
            'docs/brisa.ico' = 'docs/brisa.ico'
            'docs/brisa.png' = 'docs/brisa.png'
            'docs/download.js' = 'docs/download.js'
            'docs/styles.css' = 'docs/styles.css'
            'PUBLICAR.md' = 'installer/PUBLICAR.md'
            "release/$installer" = (Join-Path $output $installer)
            "release/$latestInstaller" = (Join-Path $output $latestInstaller)
            'release/SHA256SUMS.txt' = (Join-Path $output 'SHA256SUMS.txt')
        }
        foreach ($report in Get-ChildItem -LiteralPath 'docs' -Filter 'benchmark-*.json' -File) {
            $benchmark = "docs/$($report.Name)"
            $files[$benchmark] = $benchmark
        }
        foreach ($file in $files.GetEnumerator()) {
            [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $archive, (Resolve-Path -LiteralPath $file.Value).Path, $file.Key
            )
        }
        foreach ($page in 'index.html', 'es.html', 'en.html') {
            $entry = $archive.CreateEntry("docs/$page")
            $writer = [System.IO.StreamWriter]::new($entry.Open(), [System.Text.UTF8Encoding]::new($false))
            try {
                $writer.Write((Get-Content -LiteralPath "docs/$page" -Raw -Encoding UTF8).Replace('../target/distribution/', '../release/'))
            } finally {
                $writer.Dispose()
            }
        }
    } finally {
        $archive.Dispose()
    }
    Move-Item -LiteralPath $temporaryKit -Destination $kit -Force
    Get-Item -LiteralPath (Join-Path $output $installer), (Join-Path $output $latestInstaller), $kit
} finally {
    Pop-Location
}

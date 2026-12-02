$ErrorActionPreference = 'Stop'
$dataPath = Join-Path $PSScriptRoot '../data'
$files = @(Get-ChildItem -LiteralPath $dataPath -File -Filter '*.json' |
    Where-Object { $_.Name -notin @('catalog.json', 'test.json') } |
    Sort-Object Name | ForEach-Object {
        $exam = Get-Content -LiteralPath $_.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
        if (-not ($exam.titulo -is [string]) -or -not $exam.titulo.Trim() -or -not $exam.preguntas) {
            throw "Test no válido: $($_.Name)"
        }
        $_.Name
    })
$json = ConvertTo-Json -InputObject $files
[IO.File]::WriteAllText((Join-Path $dataPath 'catalog.json'), $json, [Text.UTF8Encoding]::new($false))
Write-Output "Catálogo generado: $($files.Count) tests."

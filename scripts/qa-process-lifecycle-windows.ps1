[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$currentDirectory = [IO.Path]::GetFullPath((Get-Location).Path)
if (-not [string]::Equals($currentDirectory, $projectRoot, [StringComparison]::OrdinalIgnoreCase)) {
    throw "Execute este teste a partir da raiz do Normandy Desktop: $projectRoot"
}

$nodeCommand = Get-Command node.exe -ErrorAction Stop
$nodePath = [IO.Path]::GetFullPath($nodeCommand.Source)
$testPath = Join-Path $PSScriptRoot 'qa-process-lifecycle.test.mjs'
if ($null -eq ('NormandyQaNativeProcessApi' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class NormandyQaNativeProcessApi {
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool GetExitCodeProcess(IntPtr processHandle, out uint exitCode);
}
'@
}
$runId = [Guid]::NewGuid().ToString()
$testStartedAt = Get-Date
$priorRunId = $env:NORMANDY_QA_PROCESS_TEST_RUN
$testExitCode = $null
$runnerState = 'not-started'
$executionFailure = $null
$runnerTimeoutSeconds = 90
$runnerIdentity = $null
$watchdogTerminated = [Collections.Generic.List[int]]::new()
$watchdogErrors = [Collections.Generic.List[string]]::new()

function Get-RunFixtureProcesses {
    @(Get-CimInstance Win32_Process | Where-Object {
        [string]::Equals([string]$_.ExecutablePath, $nodePath, [StringComparison]::OrdinalIgnoreCase) -and
        $_.CreationDate -ge $testStartedAt -and
        -not [string]::IsNullOrWhiteSpace([string]$_.CommandLine) -and
        ([string]$_.CommandLine).IndexOf($runId, [StringComparison]::Ordinal) -ge 0
    })
}

function Get-RunTestControllerProcesses {
    @(Get-RunFixtureProcesses | Where-Object {
        ([string]$_.CommandLine).IndexOf('qa-process-lifecycle.test.mjs', [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
        ([string]$_.CommandLine).IndexOf('--run-id', [StringComparison]::OrdinalIgnoreCase) -ge 0
    })
}

function Test-SameRunFixtureIdentity {
    param(
        [Parameter(Mandatory = $true)]$Expected,
        [Parameter(Mandatory = $true)]$Current
    )

    if ([int]$Expected.ProcessId -ne [int]$Current.ProcessId) { return $false }
    if ([System.Management.ManagementDateTimeConverter]::ToDmtfDateTime($Expected.CreationDate) -cne
        [System.Management.ManagementDateTimeConverter]::ToDmtfDateTime($Current.CreationDate)) { return $false }
    if ([string]$Expected.ExecutablePath -cne [string]$Current.ExecutablePath) { return $false }
    if ([string]$Expected.CommandLine -cne [string]$Current.CommandLine) { return $false }
    if ([string]$Current.CommandLine -notlike "*$runId*") { return $false }
    return $true
}

function Wait-RunFixtureIdentityExit {
    param(
        [Parameter(Mandatory = $true)]$Candidate,
        [ValidateRange(1, 30000)][int]$TimeoutMs = 5000
    )

    $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
    do {
        $current = Get-CimInstance Win32_Process -Filter "ProcessId = $([int]$Candidate.ProcessId)" -ErrorAction Stop
        if ($null -eq $current -or -not (Test-SameRunFixtureIdentity -Expected $Candidate -Current $current)) { return $true }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)

    $last = Get-CimInstance Win32_Process -Filter "ProcessId = $([int]$Candidate.ProcessId)" -ErrorAction Stop
    return ($null -eq $last -or -not (Test-SameRunFixtureIdentity -Expected $Candidate -Current $last))
}

function Stop-ExactRunFixtureProcess {
    param([Parameter(Mandatory = $true)]$Candidate)

    $expectedPid = [int]$Candidate.ProcessId
    $expectedCreated = [System.Management.ManagementDateTimeConverter]::ToDmtfDateTime($Candidate.CreationDate)
    $expectedImage = [string]$Candidate.ExecutablePath
    $expectedCommandLine = [string]$Candidate.CommandLine

    $current = Get-CimInstance Win32_Process -Filter "ProcessId = $expectedPid" -ErrorAction Stop
    if ($null -eq $current) { return $false }
    if (-not (Test-SameRunFixtureIdentity -Expected $Candidate -Current $current) -or
        [System.Management.ManagementDateTimeConverter]::ToDmtfDateTime($current.CreationDate) -cne $expectedCreated -or
        [string]$current.ExecutablePath -cne $expectedImage -or
        [string]$current.CommandLine -cne $expectedCommandLine) {
        throw "Identidade mudou para PID $expectedPid; fixture preservada."
    }

    try {
        $handle = [Diagnostics.Process]::GetProcessById($expectedPid)
    }
    catch {
        if (Wait-RunFixtureIdentityExit -Candidate $Candidate -TimeoutMs 5000) { return $false }
        throw
    }
    try {
        $handleStart = $handle.StartTime
        $expectedStart = [System.Management.ManagementDateTimeConverter]::ToDateTime($expectedCreated)
        if ([Math]::Abs(($handleStart.ToUniversalTime() - $expectedStart.ToUniversalTime()).TotalSeconds) -gt 1 -or
            -not [string]::Equals($handle.MainModule.FileName, $expectedImage, [StringComparison]::OrdinalIgnoreCase)) {
            throw "Handle não corresponde à identidade completa do PID $expectedPid; fixture preservada."
        }

        $rechecked = Get-CimInstance Win32_Process -Filter "ProcessId = $expectedPid" -ErrorAction Stop
        if ($null -eq $rechecked -or
            [System.Management.ManagementDateTimeConverter]::ToDmtfDateTime($rechecked.CreationDate) -cne $expectedCreated -or
            [string]$rechecked.ExecutablePath -cne $expectedImage -or
            [string]$rechecked.CommandLine -cne $expectedCommandLine) {
            throw "Revalidação final falhou para PID $expectedPid; fixture preservada."
        }

        $handle.Kill()
        if (-not $handle.WaitForExit(5000)) { throw "Timeout encerrando o processo fixture PID $expectedPid." }
        if (-not (Wait-RunFixtureIdentityExit -Candidate $Candidate -TimeoutMs 5000)) {
            throw "O handle confirmou a saída, mas a identidade do PID $expectedPid continua visível após 5 s."
        }
        return $true
    }
    finally {
        $handle.Dispose()
    }
}

try {
    if (-not (Test-Path -LiteralPath $testPath -PathType Leaf)) { throw "Teste Node ausente: $testPath" }
    if ((Get-RunFixtureProcesses).Count -ne 0) { throw 'Colisão improvável de RunId; nada foi iniciado.' }

    $env:NORMANDY_QA_PROCESS_TEST_RUN = $runId
    Write-Host "RunId isolado: $runId"
    Write-Host 'Fixtures: somente processos Node iniciados por qa-process-lifecycle.test.mjs; sentinel sem portas/serviços.'
    $runner = Start-Process -FilePath $nodePath -ArgumentList "`"$testPath`" --run-id $runId" `
        -WorkingDirectory $projectRoot -NoNewWindow -PassThru
    $runnerIdentities = @(Get-RunTestControllerProcesses | Where-Object { [int]$_.ProcessId -eq $runner.Id })
    if ($runnerIdentities.Count -ne 1) { throw 'Identidade única do runner Node não pôde ser associada ao RunId.' }
    $runnerIdentity = $runnerIdentities[0]
    $runnerExpectedStart = [System.Management.ManagementDateTimeConverter]::ToDateTime(
        [System.Management.ManagementDateTimeConverter]::ToDmtfDateTime($runnerIdentity.CreationDate))
    if ([Math]::Abs(($runner.StartTime.ToUniversalTime() - $runnerExpectedStart.ToUniversalTime()).TotalSeconds) -gt 1 -or
        -not [string]::Equals($runner.MainModule.FileName, $nodePath, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'O handle Start-Process não corresponde à identidade CIM do runner Node.'
    }
    $runnerProcessHandle = $runner.Handle
    $runnerState = 'running'
    $deadline = (Get-Date).AddSeconds($runnerTimeoutSeconds)
    while ($true) {
        if ($runner.HasExited) {
            if (-not $runner.WaitForExit(5000)) {
                $runnerState = 'termination-timeout'
                break
            }
            if (-not $runner.HasExited) { throw 'Node runner voltou a aparecer ativo após WaitForExit().' }

            [uint32]$nativeExitCode = 0
            $exitCodeAvailable = [NormandyQaNativeProcessApi]::GetExitCodeProcess($runnerProcessHandle, [ref]$nativeExitCode)
            if ($exitCodeAvailable) {
                # WaitForExit confirmou o término; 259 também pode ser um código de saída legítimo.
                $testExitCode = [long]$nativeExitCode
                $runnerState = 'completed'
            }
            else {
                $win32Error = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
                $executionFailure = "GetExitCodeProcess falhou com erro Win32 $win32Error."
                $runnerState = 'exit-code-unavailable'
            }
            break
        }
        if ((Get-Date) -ge $deadline) {
            $runnerState = 'timed-out'
            $timedOutRunners = @(Get-RunTestControllerProcesses)
            if ($timedOutRunners.Count -eq 1) {
                $timedOutRunner = $timedOutRunners[0]
                if ($null -ne $runnerIdentity -and -not (Test-SameRunFixtureIdentity -Expected $runnerIdentity -Current $timedOutRunner)) {
                    throw 'A identidade do runner mudou antes do timeout; nenhum PID será reutilizado.'
                }
                $runnerIdentity = $timedOutRunner
                if (Stop-ExactRunFixtureProcess -Candidate $timedOutRunner) {
                    $watchdogTerminated.Add([int]$timedOutRunner.ProcessId)
                }
            }
            elseif ($timedOutRunners.Count -gt 1) {
                throw 'Mais de um runner Node corresponde ao RunId; nenhum será escolhido por PID.'
            }
            break
        }
        $controllers = @(Get-RunTestControllerProcesses)
        if ($controllers.Count -gt 1) { throw 'Mais de um runner Node corresponde ao RunId; nenhum será escolhido por PID.' }
        if ($controllers.Count -eq 1) {
            $controller = $controllers[0]
            if ($null -eq $runnerIdentity) { $runnerIdentity = $controller }
            elseif (-not (Test-SameRunFixtureIdentity -Expected $runnerIdentity -Current $controller)) {
                throw 'A identidade CIM do runner Node mudou durante a execução.'
            }
        }
        Start-Sleep -Milliseconds 250
    }
}
catch {
    $executionFailure = $_.Exception.Message
}
finally {
    try {
        $remainingFixtures = Get-RunFixtureProcesses | Sort-Object CreationDate -Descending
        foreach ($fixture in $remainingFixtures) {
            try {
                if (Stop-ExactRunFixtureProcess -Candidate $fixture) { $watchdogTerminated.Add([int]$fixture.ProcessId) }
            }
            catch {
                $watchdogErrors.Add($_.Exception.Message)
            }
        }
        $remainingAfterWatchdog = Get-RunFixtureProcesses
        foreach ($fixture in $remainingAfterWatchdog) {
            if (-not (Wait-RunFixtureIdentityExit -Candidate $fixture -TimeoutMs 5000)) {
                $watchdogErrors.Add("A identidade da fixture continua ativa após 5 s: PID $($fixture.ProcessId).")
            }
        }
    }
    catch {
        $watchdogErrors.Add($_.Exception.Message)
    }

    if ($null -eq $priorRunId) { Remove-Item Env:\NORMANDY_QA_PROCESS_TEST_RUN -ErrorAction SilentlyContinue }
    else { $env:NORMANDY_QA_PROCESS_TEST_RUN = $priorRunId }
}

$nodeExitLabel = switch ($runnerState) {
    'completed' { [string]$testExitCode; break }
    'exit-code-unavailable' { 'código indisponível após término confirmado'; break }
    'termination-timeout' { 'timeout aguardando sinal de término; código indisponível'; break }
    'timed-out' {
        if ($null -eq $testExitCode) { "timeout após $runnerTimeoutSeconds s; código indisponível" }
        else { "timeout após $runnerTimeoutSeconds s; código após watchdog: $testExitCode" }
        break
    }
    'running' { 'processo ainda ativo'; break }
    'execution-error' { 'erro no worker ou na execução'; break }
    'result-unavailable' { 'resultado do worker indisponível'; break }
    default { 'processo não iniciado' }
}
if ($watchdogErrors.Count -gt 0) {
    $watchdogErrors | ForEach-Object { Write-Host "FAIL: $_" -ForegroundColor Red }
    throw "FAIL: não foi possível confirmar a remoção segura de todas as fixtures deste RunId (exit code Node: $nodeExitLabel)."
}
if ($watchdogTerminated.Count -gt 0) {
    throw "FAIL: limpeza automática incompleta; watchdog recolheu somente fixtures próprias PID(s) $($watchdogTerminated -join ', ') (exit code Node: $nodeExitLabel)."
}
if ($null -ne $executionFailure) { throw "FAIL: harness de ciclo de vida (estado/exit code Node: $nodeExitLabel): $executionFailure" }
if ($runnerState -eq 'timed-out') { throw "FAIL: processo Node excedeu $runnerTimeoutSeconds s (exit code Node: indisponível por timeout)." }
if ($runnerState -eq 'termination-timeout') {
    throw 'FAIL: WaitForExit excedeu 5 s (exit code Node: indisponível por timeout).'
}
if ($runnerState -eq 'exit-code-unavailable') { throw 'FAIL: processo Node terminou, mas seu exit code não pôde ser obtido; sucesso não presumido.' }
if ($runnerState -ne 'completed') { throw "FAIL: runner Node não concluiu normalmente (estado: $runnerState; exit code: $nodeExitLabel)." }
if ($testExitCode -ne 0) { throw "FAIL: teste de ciclo de vida retornou exit code Node $testExitCode." }

Write-Host "PASS: limpeza, preservação, falhas IPC/timeouts e zero órfãos para RunId $runId." -ForegroundColor Green

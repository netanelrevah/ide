# The IDE's shell integration (shell_integration.rs), run after the profile: the prompt it set, wrapped to mark how the
# last command ended (OSC 133 D), the prompt (A), where the next command starts (B) and the folder (OSC 7). The wrapped
# prompt still reads the command's $? (Write-Error sets it back) and LASTEXITCODE. herdr-core's own hook, which this
# one replaces, tells Windows the folder, so that stays. Its lines join with "; " into one -Command: no script file
# for the execution policy to block.
$global:__ide_user_prompt = $function:prompt
function global:prompt {
    $succeeded = $global:?; $nativeExitCode = $global:LASTEXITCODE
    if (-not $succeeded) { Write-Error '' -ErrorAction Ignore }
    
    $userPrompt = & $global:__ide_user_prompt
    $global:LASTEXITCODE = $nativeExitCode
    $escape = [char]27; $bell = [char]7; $folderUrl = ''
    $location = $ExecutionContext.SessionState.Path.CurrentLocation
    if ($location.Provider.Name -eq 'FileSystem') {
        try {
            [Environment]::CurrentDirectory = $location.ProviderPath
            $folderUrl = ([uri]$location.ProviderPath).AbsoluteUri
        } catch {}
    }
    
    $exitCode = if ($succeeded) { 0 } elseif ($nativeExitCode) { $nativeExitCode } else { 1 }
    $commandEnded = -join ($escape, ']133;D;', $exitCode, $bell)
    $folder = -join ($escape, ']7;', $folderUrl, $bell)
    $promptStarts = -join ($escape, ']133;A', $bell)
    $commandStarts = -join ($escape, ']133;B', $bell)
    -join ($commandEnded, $folder, $promptStarts, $userPrompt, $commandStarts)
}

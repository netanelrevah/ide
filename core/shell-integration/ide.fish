# The IDE's shell integration (shell_integration.rs), fish's init command, after the person's config: how the last
# command ended (OSC 133 D), the folder (OSC 7) and the prompt (A) before each prompt, where the command starts (B) at
# the end of the prompt they set.
function __ide_remember_exit_code --on-event fish_postexec
    set --global __ide_exit_code $status
end
function __ide_mark_command_ended --on-event fish_prompt
    printf '\e]133;D;%s\a\e]7;file://%s%s\a\e]133;A\a' "$__ide_exit_code" $hostname $PWD
end
functions --copy fish_prompt __ide_user_prompt
function fish_prompt
    __ide_user_prompt
    printf '\e]133;B\a'
end

# The IDE's shell integration (shell_integration.rs), bash's --init-file: the person's startup files first (a Mac's
# shells are login ones, as herdr-core starts them), then the marks: how the last command ended (OSC 133 D), the folder
# (OSC 7) and the prompt (A) before it, where the command starts (B) at its end. The first hook reads the command's $?,
# each gives it on; the last one runs after any that set PS1.
if [[ $OSTYPE == darwin* ]]; then
    [ -r /etc/profile ] && . /etc/profile
    for __ide_login_file in ~/.bash_profile ~/.bash_login ~/.profile; do
        [ -r "$__ide_login_file" ] && { . "$__ide_login_file"; break; }
    done
    unset __ide_login_file
else
    [ -r ~/.bashrc ] && . ~/.bashrc
fi
__ide_mark_command_ended() {
    __ide_exit_code=$?
    printf '\033]133;D;%s\a\033]7;file://%s%s\a\033]133;A\a' "$__ide_exit_code" "$HOSTNAME" "$PWD"
    return $__ide_exit_code
}
__ide_mark_command_start() {
    [[ $PS1 == *'133;B'* ]] || PS1+='\[\033]133;B\a\]'
    return $__ide_exit_code
}
PROMPT_COMMAND=$'__ide_mark_command_ended\n'"$PROMPT_COMMAND"$'\n__ide_mark_command_start'

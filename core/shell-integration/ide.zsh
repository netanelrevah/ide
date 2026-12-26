# The IDE's marks for zsh: before each prompt how the last command ended (OSC 133 D), the folder (OSC 7) and the
# prompt (A); where the command starts (B) as the line editor starts, so no PS1 a theme sets loses it.
__ide_mark_command_ended() {
    printf '\033]133;D;%s\a\033]7;file://%s%s\a\033]133;A\a' "$?" "$HOST" "$PWD"
}
__ide_mark_command_start() {
    printf '\033]133;B\a'
}
precmd_functions+=(__ide_mark_command_ended)
autoload -Uz add-zle-hook-widget && add-zle-hook-widget line-init __ide_mark_command_start

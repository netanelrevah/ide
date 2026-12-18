# The IDE's shell integration (shell_integration.rs): zsh starts with ZDOTDIR here for this file alone. It hands the
# person's ZDOTDIR back (zsh reads the rest of their startup files from it), runs their .zshenv, and in an interactive
# shell adds the marks.
if [[ -n $IDE_USER_ZDOTDIR ]]; then ZDOTDIR=$IDE_USER_ZDOTDIR; else unset ZDOTDIR; fi
[[ -r ${ZDOTDIR:-$HOME}/.zshenv ]] && source ${ZDOTDIR:-$HOME}/.zshenv
[[ -o interactive ]] && source $IDE_SHELL_INTEGRATION
unset IDE_USER_ZDOTDIR IDE_SHELL_INTEGRATION

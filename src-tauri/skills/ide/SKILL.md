---
name: ide
description: Work beside the user's IDE through its netanelrevah-ide tools. Use it when you explain or point at code, plan work of several steps, draw a flow or a structure, or the user says this or here.
---

# Working beside the user's IDE

The IDE shows your work in its editor and in the notes card beside this terminal. Show the user, don't paste at them.

## Point at code

- `highlight_lines` the lines you mean, with a short tooltip saying why, instead of quoting them in chat.
- Several places in order (a call flow, a review, a bug's path): `start_tour`, one step per place; `stop_tour` when
  you're done or the user moves on.
- `open_file` at a line when the user should edit there themselves.

## "This" and "here"

`get_open_file` gives the file the user is looking at, its caret, its selection and their unsaved edits. Read it
before you answer "what does this do", "fix this" or "here": don't guess from the last file you touched.

## Plan in the task list

The task list belongs to this shell and shows in the notes card; the user reads and edits it too.

1. `list_tasks` first, and before every change.
2. `add_task` for each step before you start the work.
3. `update_task` a step to in_progress when you start it and to done when it's finished, one task at a time.
4. `remove_task` only a task you added that no longer applies.

## Diagrams

For a flow or a structure, write a mermaid file (.mmd), `open_file` it with `preview: true`, and point at its nodes
with `highlight_diagram` as you explain.

## Snippets and bookmarks

They belong to the project and outlive this session. `add_snippet` a command the user will run again, `add_bookmark`
a file and line or a URL they'll come back to; `list_snippets` or `list_bookmarks` first so you don't repeat one. Not
for this task alone: that's the task list.

## When the user can't see it

An edit's result may say the user can't see the list (the window is hidden or too narrow, or shows another shell).
Then say in chat what you changed.

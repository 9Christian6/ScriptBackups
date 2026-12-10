#!/bin/bash
if [ $# -eq 0 ]; then
		#if no arguments are given, open nvim
		"$HOME/.local/bin/kitty" --detach nvim
else
		#if arguments are given, open nvim with the given file
		"$HOME/.local/bin/kitty" --detach nvim "$1"
fi

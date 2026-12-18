#!/bin/bash
if [ $# -eq 0 ]; then
		#if no arguments are given, open nvim
		kitty -e nvim
else
		#if arguments are given, open nvim with the given file
		kitty -e nvim $1
fi

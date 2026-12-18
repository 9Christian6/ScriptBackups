#!/bin/bash

ps -eo pid,comm,%cpu --sort=-%cpu | awk -v c=$(nproc) 'NR>1 {printf "%-8s %-20s %5.1f%%\n", $1, $2, $3/c; if(++n==5) exit}'

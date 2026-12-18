#!/usr/bin/env bash

export LC_ALL=C

ps -eo comm=,rss= |
    awk '{
        memory[$1] += $2
    }
    END {
        for (process in memory)
            printf "%s\t%d\n", process, memory[process]
    }' |
    sort -k2,2nr |
    head -n 5 |
    awk 'BEGIN {
        printf "%-16s %8s\n", "Process", "RAM"
        print "-------------------------"
    }
    {
        printf "%-16.16s %5.2f GB\n", $1, $2 * 1024 / 1e9
    }'

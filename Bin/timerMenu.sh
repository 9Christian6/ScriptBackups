#!/bin/bash

chosen=$(echo -e \
"5 Minutes\n\
10 Minutes\n\
15 Minutes\n\
Custom\n\
Kill All Timers\n\
Cancel\
"| rofi -dmenu -i -no-custom -theme popup.rasi)


if [[ $chosen = "5 Minutes" ]]; then
  exec /home/christian/Bin/timer.py -m 5
  exec notify-send "Bar"
elif [[ $chosen = "10 Minutes" ]]; then
  exec /home/christian/Bin/timer.py -m 10
elif [[ $chosen = "15 Minutes" ]]; then
  exec /home/christian/Bin/timer.py -m 15
elif [[ $chosen = "Custom" ]]; then
  TIME=$(rofi -dmenu -i -P "Time in Minutes: " -theme command-palette.rasi)
  exec /home/christian/Bin/timer.py -m $TIME
  exec notify-send $TIME
elif [[ $chosen = "Cancel" ]]; then
  :
elif [[ $chosen = "Kill All Timers" ]]; then
  exec /home/christian/Bin/timer.py --stop-all
fi

using Toybox.Application;
using Toybox.Graphics;
using Toybox.System;
using Toybox.Time;
using Toybox.Time.Gregorian;
using Toybox.WatchUi;

class DayAgendaApp extends Application.AppBase {
    function initialize() {
        AppBase.initialize();
    }

    function getInitialView() {
        var view = new AgendaView();
        return [view, new AgendaInput(view)];
    }
}

class AgendaView extends WatchUi.View {
    const ROW_TOP = 56;
    const ROW_HEIGHT = 45;
    const VISIBLE_ROWS = 3;
    const INK = 0xffffff;
    const MUTED = 0xaaaaaa;
    const ACCENT = 0x55ffaa;
    const RULE = 0x555555;
    const DETAIL_TOP = 53;
    const DETAIL_ROWS = 7;

    var dayIndex = -1;
    var dayLabel = "";
    var events = [];
    var offset = 0;
    var activeEvent = null;
    var detailLines = null;
    var detailOffset = 0;
    var detailTitleLines = 0;

    function initialize() {
        View.initialize();
        selectToday();
    }

    function todayKey() {
        var now = Gregorian.info(Time.now(), Time.FORMAT_SHORT);
        return now.year * 10000 + now.month * 100 + now.day;
    }

    function selectToday() {
        var index = CalendarSnapshot.dayIndex(todayKey());
        if (index < 0) {
            dayIndex = -1;
            return;
        }
        showDay(index);
    }

    function showDay(index) {
        var day = CalendarSnapshot.day(index);
        dayIndex = index;
        dayLabel = day[0];
        events = day[1];
        offset = 0;
    }

    function changeDay(delta) {
        if (dayIndex < 0) {
            showDay(todayKey() < CalendarSnapshot.FIRST_DAY ? 0 : CalendarSnapshot.DAY_COUNT - 1);
        } else {
            var next = dayIndex + delta;
            if (next >= 0 && next < CalendarSnapshot.DAY_COUNT) {
                showDay(next);
            }
        }
        WatchUi.requestUpdate();
    }

    function scroll(delta) {
        if (activeEvent != null) {
            if (detailLines != null && detailOffset + delta >= 0
                    && detailOffset + delta < detailLines.size() - DETAIL_ROWS + 1) {
                detailOffset += delta;
            }
        } else if (offset + delta >= 0 && offset + delta < events.size() - VISIBLE_ROWS + 1) {
            offset += delta;
        }
        WatchUi.requestUpdate();
    }

    function closeDetails() {
        if (activeEvent == null) {
            return false;
        }
        activeEvent = null;
        detailLines = null;
        WatchUi.requestUpdate();
        return true;
    }

    function tap(x, y) {
        if (activeEvent != null) {
            if (y < 51) {
                closeDetails();
            } else if (y > 190) {
                scroll(1);
            }
        } else if (y < ROW_TOP) {
            if (x < 75) {
                changeDay(-1);
            } else if (x > 165) {
                changeDay(1);
            } else {
                selectToday();
            }
        } else if (y < ROW_TOP + VISIBLE_ROWS * ROW_HEIGHT && dayIndex >= 0) {
            var position = offset + (y - ROW_TOP) / ROW_HEIGHT;
            if (position < events.size()) {
                activeEvent = events[position];
                detailOffset = 0;
                detailLines = null;
            }
        }
        WatchUi.requestUpdate();
    }

    function onUpdate(dc) {
        dc.setColor(INK, Graphics.COLOR_BLACK);
        dc.clear();
        if (activeEvent != null) {
            drawDetails(dc);
        } else {
            drawAgenda(dc);
        }
    }

    function drawAgenda(dc) {
        var center = dc.getWidth() / 2;
        if (dayIndex < 0) {
            draw(dc, center, 39, Graphics.FONT_SMALL, "Day Agenda", ACCENT, true);
            draw(dc, center, 94, Graphics.FONT_TINY, "Today is outside", INK, true);
            draw(dc, center, 116, Graphics.FONT_TINY, "the saved dates", INK, true);
            draw(dc, center, 152, Graphics.FONT_XTINY, "Swipe to browse saved days", MUTED, true);
            draw(dc, center, 173, Graphics.FONT_XTINY, "Refresh over USB", MUTED, true);
            return;
        }

        draw(dc, center, 29, Graphics.FONT_SMALL, dayLabel, ACCENT, true);
        if (dayIndex > 0) {
            draw(dc, 52, 31, Graphics.FONT_TINY, "<", MUTED, true);
        }
        if (dayIndex < CalendarSnapshot.DAY_COUNT - 1) {
            draw(dc, 188, 31, Graphics.FONT_TINY, ">", MUTED, true);
        }

        if (events.size() == 0) {
            draw(dc, center, 108, Graphics.FONT_SMALL, "No events", MUTED, true);
            return;
        }

        var shown = 0;
        for (var row = 0; row < VISIBLE_ROWS && offset + row < events.size(); row++) {
            var entry = events[offset + row];
            var y = ROW_TOP + row * ROW_HEIGHT;
            draw(dc, 37, y, Graphics.FONT_XTINY, entry[1], ACCENT, false);
            var title = entry[0];
            draw(dc, 37, y + 15, Graphics.FONT_TINY,
                shorten(dc, title, Graphics.FONT_TINY, 166), INK, false);
            dc.setColor(RULE, Graphics.COLOR_BLACK);
            dc.drawLine(37, y + ROW_HEIGHT - 2, 203, y + ROW_HEIGHT - 2);
            shown++;
        }
        var range = (offset + 1).toString() + "-" + (offset + shown).toString()
            + " / " + events.size().toString();
        draw(dc, center, 200, Graphics.FONT_XTINY, range, MUTED, true);
    }

    function drawDetails(dc) {
        var center = dc.getWidth() / 2;
        draw(dc, center, 26, Graphics.FONT_XTINY, "<  Agenda", ACCENT, true);
        if (detailLines == null) {
            detailLines = [];
            wrap(dc, activeEvent[0], 158);
            detailTitleLines = detailLines.size();
            detailLines.add("");
            wrap(dc, activeEvent[2], 158);
            detailLines.add("");
            detailLines.add(dayLabel);
        }
        var visible = detailLines.size() - detailOffset;
        if (visible > DETAIL_ROWS) {
            visible = DETAIL_ROWS;
        }
        for (var row = 0; row < visible; row++) {
            var index = detailOffset + row;
            draw(dc, center, DETAIL_TOP + row * 20, Graphics.FONT_XTINY,
                detailLines[index], index < detailTitleLines ? ACCENT : INK, true);
        }
        if (detailLines.size() > DETAIL_ROWS) {
            var range = (detailOffset + 1).toString() + "-"
                + (detailOffset + visible).toString() + " / " + detailLines.size().toString();
            draw(dc, center, 200, Graphics.FONT_XTINY, range, MUTED, true);
        }
    }

    function draw(dc, x, y, font, value, color, centered) {
        dc.setColor(color, Graphics.COLOR_TRANSPARENT);
        dc.drawText(x, y, font, value, centered ? Graphics.TEXT_JUSTIFY_CENTER
                                               : Graphics.TEXT_JUSTIFY_LEFT);
    }

    function shorten(dc, value, font, width) {
        if (dc.getTextWidthInPixels(value, font) <= width) {
            return value;
        }
        var result = "";
        var chars = value.toCharArray();
        for (var i = 0; i < chars.size(); i++) {
            var next = result + chars[i].toString();
            if (dc.getTextWidthInPixels(next + "…", font) > width) {
                break;
            }
            result = next;
        }
        return result + "…";
    }

    function wrap(dc, value, width) {
        var chars = value.toCharArray();
        var line = "";
        var word = "";
        for (var i = 0; i <= chars.size(); i++) {
            var ch = i < chars.size() ? chars[i] : '\n';
            if (ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n') {
                if (word.length() > 0) {
                    var combined = line.length() > 0 ? line + " " + word : word;
                    if (dc.getTextWidthInPixels(combined, Graphics.FONT_XTINY) > width) {
                        if (line.length() > 0) {
                            detailLines.add(line);
                        }
                        line = word;
                    } else {
                        line = combined;
                    }
                    word = "";
                }
                if (ch == '\n') {
                    detailLines.add(line);
                    line = "";
                }
            } else {
                var next = word + ch.toString();
                if (dc.getTextWidthInPixels(next, Graphics.FONT_XTINY) > width) {
                    if (line.length() > 0) {
                        detailLines.add(line);
                        line = "";
                    }
                    detailLines.add(word);
                    word = ch.toString();
                } else {
                    word = next;
                }
            }
        }
    }
}

class AgendaInput extends WatchUi.BehaviorDelegate {
    var agenda;

    function initialize(view) {
        BehaviorDelegate.initialize();
        agenda = view;
    }

    function onTap(event) {
        var point = event.getCoordinates();
        agenda.tap(point[0], point[1]);
        return true;
    }

    function onSwipe(event) {
        var direction = event.getDirection();
        if (direction == WatchUi.SWIPE_UP) {
            agenda.scroll(1);
        } else if (direction == WatchUi.SWIPE_DOWN) {
            agenda.scroll(-1);
        } else if (direction == WatchUi.SWIPE_RIGHT && agenda.closeDetails()) {
            return true;
        } else if (agenda.activeEvent == null) {
            agenda.changeDay(direction == WatchUi.SWIPE_LEFT ? 1 : -1);
        }
        return true;
    }

    function onKey(event) {
        if (event.getKey() != WatchUi.KEY_ENTER && event.getKey() != WatchUi.KEY_START) {
            return false;
        }
        if (!agenda.closeDetails()) {
            System.exit();
        }
        return true;
    }

    function onBack() {
        return agenda.closeDetails();
    }
}

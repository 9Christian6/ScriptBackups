"""Regression checks that do not focus desktop windows or move real tabs."""

import contextlib
import io
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from urllib.parse import unquote_plus

import brotabControle as control


def window(identifier, x=0, y=0, width=100, height=100):
    return SimpleNamespace(
        id=identifier, window=identifier + 100, name=f"Tab {identifier} - Brave",
        window_class="Brave-browser", window_instance="brave-browser",
        rect=SimpleNamespace(x=x, y=y, width=width, height=height),
    )


class DirectionTests(unittest.TestCase):
    def test_all_directions_and_no_neighbor(self):
        source = window(1, 100, 100)
        neighbors = {
            "left": window(2, 0, 100), "right": window(3, 200, 100),
            "up": window(4, 100, 0), "down": window(5, 100, 200),
        }
        for side, expected in neighbors.items():
            with self.subTest(side=side):
                self.assertIs(control.choose_target_window(source, [source, *neighbors.values()], side), expected)
        self.assertIsNone(control.choose_target_window(source, [source], "left"))

    def test_aligned_neighbor_beats_nearer_diagonal(self):
        source = window(1)
        diagonal = window(2, 101, 200)
        aligned = window(3, 300, 0)
        self.assertIs(control.choose_target_window(source, [diagonal, aligned], "right"), aligned)


class BrotabTests(unittest.TestCase):
    def test_ids_preserve_order_and_separate_similar_window_numbers(self):
        tabs = control.get_tab_ids("a.10.9\tFirst\thttps://example.com\n\na.1.3\tSecond\na.1.2\tThird\n")
        self.assertEqual([tab for tab in tabs if control.tab_to_window_id(tab) == "a.1"], ["a.1.3", "a.1.2"])
        with self.assertRaisesRegex(RuntimeError, "Invalid Brotab tab ID"):
            control.get_tab_ids("unexpected diagnostic output")

    @patch.object(control, "run_command", return_value="a.\tlocalhost:4625\t123\tBrave\nb.\t127.0.0.1:4626\t456\tFirefox\n")
    def test_client_prefixes_match_tab_prefixes(self, _run):
        self.assertEqual(control.get_brotab_clients("brotab"), {"a": "localhost:4625", "b": "127.0.0.1:4626"})

    @patch.object(control, "urlopen", return_value=io.BytesIO(
        "1.11\tGrüße\thttps://example.com\n2.20\tDestination\thttps://example.org\n".encode()
    ))
    def test_direct_mediator_read_preserves_titles_and_client_prefix(self, urlopen):
        self.assertEqual(
            control.read_brotab_rows("localhost:4626", "b", "list_tabs"),
            "b.1.11\tGrüße\thttps://example.com\nb.2.20\tDestination\thttps://example.org",
        )
        urlopen.assert_called_once_with("http://localhost:4626/list_tabs", timeout=control.COMMAND_TIMEOUT)

    @patch.object(control, "urlopen")
    def test_move_uses_ordered_append_indices(self, urlopen):
        control.move_tabs_via_brotab_api({"a": "localhost:4625"}, ["a.1.42", "a.1.11"], "a.2", 3)
        url = urlopen.call_args.args[0]
        self.assertEqual(unquote_plus(url), "http://localhost:4625/move_tabs/42 2 3,11 2 4")
        self.assertEqual(urlopen.call_args.kwargs["timeout"], control.COMMAND_TIMEOUT)

    @patch.object(control, "urlopen")
    def test_invalid_move_never_calls_api(self, urlopen):
        for tabs, target in [(["b.1.3"], "a.2"), (["a.2.3"], "a.2")]:
            with self.subTest(tabs=tabs, target=target), self.assertRaises(RuntimeError):
                control.move_tabs_via_brotab_api({"a": "localhost:4625"}, tabs, target, 1)
        urlopen.assert_not_called()

    @patch.object(control, "urlopen")
    def test_merge_keeps_unopened_tabs_inactive_and_preserves_final_order(self, urlopen):
        # Simulate sequential browser moves. Removing the active tab while
        # neighbors remain would activate one of those unopened neighbors.
        for count in (1, 3, 5):
            original = list(range(40, 40 + count))
            for selected in original:
                with self.subTest(count=count, selected=selected):
                    source = original.copy()
                    destination = [10, 11]
                    control.move_tabs_via_brotab_api(
                        {"a": "localhost:4625"},
                        [f"a.1.{tab}" for tab in source], "a.2", len(destination),
                        selected_tab=f"a.1.{selected}",
                    )
                    commands = unquote_plus(urlopen.call_args.args[0]).split("/move_tabs/")[1]
                    for command in commands.split(","):
                        tab, target, index = map(int, command.split())
                        self.assertEqual(target, 2)
                        source.remove(tab)
                        if tab == selected:
                            self.assertEqual(source, [], "An unopened neighbor would become active")
                        else:
                            self.assertIn(selected, source)
                        destination.insert(index, tab)
                    self.assertEqual(source, [])
                    self.assertEqual(destination, [10, 11, *original])

    @patch.object(control, "urlopen")
    def test_missing_selected_tab_never_calls_api(self, urlopen):
        with self.assertRaisesRegex(RuntimeError, "selected tab is not among"):
            control.move_tabs_via_brotab_api(
                {"a": "localhost:4625"}, ["a.1.42"], "a.2", 1,
                selected_tab="a.1.99",
            )
        urlopen.assert_not_called()


class MappingTests(unittest.TestCase):
    @patch.object(control, "focus_window")
    @patch.object(control.time, "sleep")
    def test_selected_tab_must_stabilize(self, _sleep, _focus):
        node = window(2)
        responses = iter(["a.1.10", "", "a.2.20", "a.2.20"])

        def run(*args):
            if args[1] == "getactivewindow":
                return str(node.window)
            self.assertEqual(args, ("brotab", "query", "+active", "+windowFocused"))
            return next(responses)

        with patch.object(control, "run_command", side_effect=run):
            self.assertEqual(control.focus_and_get_tab(Mock(), "brotab", "xdotool", node), "a.2.20")

    @patch.object(control, "focus_window")
    @patch.object(control, "run_command", return_value="999")
    def test_user_focus_change_aborts(self, _run, _focus):
        with self.assertRaisesRegex(RuntimeError, "Window focus changed"):
            control.focus_and_get_tab(Mock(), "brotab", "xdotool", window(1))

    @patch.object(control, "focus_window")
    @patch.object(control.time, "monotonic", side_effect=[0, 0, 3])
    @patch.object(control.time, "sleep")
    @patch.object(control, "run_command", side_effect=["101", "a.1.10\nb.2.20"])
    def test_ambiguous_focus_times_out(self, _run, _sleep, _clock, _focus):
        with self.assertRaisesRegex(RuntimeError, "Timed out"):
            control.focus_and_get_tab(Mock(), "brotab", "xdotool", window(1))


class SplitTests(unittest.TestCase):
    def setUp(self):
        self.source = window(1)
        self.client_map = {"a": "localhost:4625", "b": "localhost:4626"}
        patches = {
            "clients": patch.object(control, "get_brotab_clients", return_value=self.client_map),
            "selected": patch.object(control, "focus_and_get_tab", return_value="b.1.42"),
            "run": patch.object(control, "run_command"),
            "move": patch.object(control, "move_tabs_via_brotab_api"),
            "uuid": patch.object(control, "uuid4", return_value=SimpleNamespace(hex="test-marker")),
            "sleep": patch.object(control.time, "sleep"),
        }
        for name, patcher in patches.items():
            setattr(self, name, patcher.start())
            self.addCleanup(patcher.stop)
        self.created = "a.1.42\tSelected\thttps://example.com\na.2.99\tBlank\tabout:blank#brotab-split-test-marker\n"
        self.arrived = "a.2.42\tSelected\thttps://example.com\na.2.99\tBlank\tabout:blank#brotab-split-test-marker\n"
        self.command = ("brotab", "--target", "localhost:4626")

    def split(self, dry_run=False):
        with contextlib.redirect_stdout(io.StringIO()):
            return control.split_focused_tab(Mock(), "brotab", "xdotool", self.source, dry_run)

    def test_dry_run_does_not_create_or_move_tabs(self):
        self.assertEqual(self.split(dry_run=True), 0)
        self.run.assert_not_called()
        self.move.assert_not_called()

    def test_split_pins_client_moves_only_selected_tab_and_closes_placeholder(self):
        # The local extension returns no ID from open; the marked page still
        # identifies exactly which window belongs to this split operation.
        self.run.side_effect = ["", self.created, self.arrived, "", ""]
        self.assertEqual(self.split(), 0)
        self.move.assert_called_once_with({"a": "localhost:4626"}, ["a.1.42"], "a.2", 1)
        self.assertEqual(self.run.call_args_list, [
            unittest.mock.call(*self.command, "open", "a.0", input_text="about:blank#brotab-split-test-marker\n"),
            unittest.mock.call(*self.command, "list"),
            unittest.mock.call(*self.command, "list"),
            unittest.mock.call(*self.command, "close", "a.2.99"),
            unittest.mock.call(*self.command, "activate", "--focused", "a.2.42"),
        ])

    def test_changed_clients_abort_before_creating_window(self):
        self.clients.side_effect = [self.client_map, {"a": "localhost:4626"}]
        with self.assertRaisesRegex(RuntimeError, "clients changed"):
            self.split()
        self.run.assert_not_called()
        self.move.assert_not_called()

    def test_wrong_destination_does_not_move_tab(self):
        self.run.side_effect = ["", self.created.replace("a.2.99", "a.1.99")]
        with self.assertRaisesRegex(RuntimeError, "separate window"):
            self.split()
        self.move.assert_not_called()

    def test_failed_move_keeps_placeholder_and_does_not_close_selected_tab(self):
        self.run.side_effect = ["", self.created, self.created]
        with patch.object(control.time, "monotonic", side_effect=[0, 0, 0, 0, 3]):
            with self.assertRaisesRegex(RuntimeError, "Could not confirm"):
                self.split()
        self.assertFalse(any(call.args[-2] in {"close", "activate"} for call in self.run.call_args_list))

    def test_unidentified_new_window_does_not_move_any_tab(self):
        self.run.side_effect = ["", "a.1.42\tSelected\thttps://example.com\n"]
        with patch.object(control.time, "monotonic", side_effect=[0, 0, 3]):
            with self.assertRaisesRegex(RuntimeError, "identify the new Brave window"):
                self.split()
        self.move.assert_not_called()


class MainTests(unittest.TestCase):
    def setUp(self):
        self.source, self.target = window(1), window(2, x=100)
        workspace = Mock()
        workspace.leaves.return_value = [self.source, self.target]
        self.source.workspace = Mock(return_value=workspace)
        self.i3 = Mock()
        self.tree = self.i3.get_tree.return_value
        self.tree.find_focused.return_value = self.source
        self.tree.find_by_id.return_value = self.target
        self.tree.leaves.return_value = [self.source, self.target]
        self.client_map = {"a": "localhost:4625"}
        self.active = "a.1.11\tTab 1\thttps://example.com\na.2.20\tTab 2\thttps://example.org\n"
        self.listed = "a.1.42\tFirst\na.1.11\tTab 1\na.2.20\tTab 2\n"
        patches = {
            "ensure_command": patch.object(control, "ensure_command", side_effect=lambda name: name),
            "connection": patch.object(control.i3ipc, "Connection", return_value=self.i3),
            "clients": patch.object(control, "get_brotab_clients", return_value=self.client_map),
            "read": patch.object(control, "read_brotab_rows", side_effect=self.read_rows),
            "run": patch.object(control, "run_command", return_value="a.1.11"),
            "move": patch.object(control, "move_tabs_via_brotab_api"),
            "focus": patch.object(control, "focus_window"),
        }
        for name, patcher in patches.items():
            setattr(self, name, patcher.start())
            self.addCleanup(patcher.stop)

    def run_main(self, *args):
        with contextlib.redirect_stdout(io.StringIO()):
            return control.main(list(args))

    def read_rows(self, address, prefix, endpoint):
        if endpoint == "list_tabs":
            return self.listed
        self.assertEqual(endpoint, "query_tabs/eyJhY3RpdmUiOnRydWV9")
        return self.active

    def test_dry_run_does_not_change_focus_or_move_tabs(self):
        self.assertEqual(self.run_main("r", "--dry-run"), 0)
        self.move.assert_not_called()
        self.focus.assert_not_called()
        self.i3.command.assert_not_called()
        self.run.assert_called_once_with("brotab", "query", "+active", "+windowFocused")
        self.ensure_command.assert_called_once_with("brotab")
        self.assertEqual(self.read.call_count, 2)

    def test_move_appends_all_source_tabs_and_selects_previously_active_tab(self):
        self.assertEqual(self.run_main("right"), 0)
        self.move.assert_called_once_with(
            self.client_map, ["a.1.42", "a.1.11"], "a.2", 1, selected_tab="a.1.11",
        )
        self.focus.assert_not_called()
        self.i3.command.assert_not_called()
        self.run.assert_called_with(
            "brotab", "--target", "localhost:4625", "activate", "--focused", "a.2.11",
        )

    def test_activation_pins_source_client_and_remaps_prefix(self):
        self.clients.return_value = {"a": "localhost:4625", "b": "localhost:4626"}
        self.run.return_value = "b.1.11"
        self.active = self.active.replace("a.", "b.")
        self.listed = self.listed.replace("a.", "b.")
        self.assertEqual(self.run_main("right"), 0)
        self.run.assert_called_with(
            "brotab", "--target", "localhost:4626", "activate", "--focused", "a.2.11",
        )

    def test_disappeared_selected_tab_aborts_before_moving(self):
        self.listed = self.listed.replace("a.1.11", "a.1.99")
        with self.assertRaisesRegex(RuntimeError, "selected source tab disappeared"):
            self.run_main("right")
        self.move.assert_not_called()

    def test_duplicate_native_titles_are_rejected_without_focusing(self):
        other = window(3)
        other.name = self.target.name
        self.tree.leaves.return_value.append(other)
        with self.assertRaisesRegex(RuntimeError, "More than one possible Brave destination"):
            self.run_main("right")
        self.move.assert_not_called()
        self.focus.assert_not_called()

    def test_same_title_as_source_merges_into_the_other_window(self):
        self.source.name = self.target.name = "New Tab - Brave"
        self.active = "a.1.11\tNew Tab\tbrave://newtab/\na.2.20\tNew Tab\tbrave://newtab/\n"
        self.listed = self.listed.replace("Tab 2", "Tab 1")
        self.assertEqual(self.run_main("right", "--dry-run"), 0)
        self.move.assert_not_called()
        self.assertEqual(self.run_main("right"), 0)
        self.move.assert_called_once_with(
            self.client_map, ["a.1.42", "a.1.11"], "a.2", 1, selected_tab="a.1.11",
        )
        self.focus.assert_not_called()
        self.i3.command.assert_not_called()

    def test_same_title_as_source_requires_the_destination_to_be_connected(self):
        self.target.name = self.source.name
        self.active = self.active.splitlines()[0]
        with self.assertRaisesRegex(RuntimeError, "Could not uniquely identify"):
            self.run_main("right")
        self.move.assert_not_called()
        self.focus.assert_not_called()

    def test_duplicate_active_titles_are_rejected_without_focusing(self):
        self.active += "a.3.30\tTab 2\thttps://example.net\n"
        with self.assertRaisesRegex(RuntimeError, "Could not uniquely identify"):
            self.run_main("right")
        self.move.assert_not_called()
        self.focus.assert_not_called()

    def test_standalone_brave_window_can_match_a_title_without_the_suffix(self):
        self.target.window_instance = "example.org"
        self.target.name = "Tab 2"
        self.assertEqual(self.run_main("right", "--dry-run"), 0)
        self.focus.assert_not_called()

    def test_focus_change_during_discovery_aborts(self):
        self.tree.find_focused.side_effect = [self.source, self.target]
        with self.assertRaisesRegex(RuntimeError, "Window focus changed"):
            self.run_main("right")
        self.move.assert_not_called()
        self.focus.assert_not_called()

    def test_changed_clients_abort_before_moving(self):
        self.clients.side_effect = [{"a": "localhost:4625"}, {"a": "localhost:4626"}]
        with self.assertRaisesRegex(RuntimeError, "clients changed"):
            self.run_main("right")
        self.move.assert_not_called()

    def test_split_does_not_require_a_neighbor_or_workspace(self):
        self.source.workspace.return_value = None
        with patch.object(control, "split_focused_tab", return_value=0) as split:
            self.assertEqual(self.run_main("split", "--dry-run"), 0)
        split.assert_called_once_with(self.i3, "brotab", "xdotool", self.source, True)
        self.read.assert_not_called()
        self.move.assert_not_called()


if __name__ == "__main__":
    unittest.main()

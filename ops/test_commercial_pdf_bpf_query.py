# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import importlib.util
import pathlib
import unittest

spec = importlib.util.spec_from_file_location("query", pathlib.Path(__file__).with_name("commercial-pdf-bpf-query.py"))
query = importlib.util.module_from_spec(spec)
spec.loader.exec_module(query)


class KernelQueryTest(unittest.TestCase):
    def test_direct_and_effective_required(self):
        calls = []
        def inspect(fd, direction, effective):
            calls.append((fd, direction, effective))
            return {direction + 1, 99} if effective else {direction + 1}
        query.verify(42, inspect)
        self.assertEqual(calls, [(42, 0, False), (42, 0, True), (42, 1, False), (42, 1, True)])

    def test_missing_direct_or_effective_is_denied(self):
        for direction in (0, 1):
            for effective in (False, True):
                with self.assertRaises(RuntimeError):
                    query.verify(42, lambda fd, d, e: set() if (d, e) == (direction, effective) else {1})
        with self.assertRaises(RuntimeError):
            query.verify(42, lambda fd, d, e: {2} if e else {1})

    def test_syscall_failure_is_denied(self):
        def fail(*args):
            raise PermissionError(1, "denied")
        with self.assertRaises(PermissionError):
            query.verify(42, fail)

    def test_uapi_layout(self):
        self.assertEqual(query.ctypes.sizeof(query.Query), 32)
        self.assertEqual(query.Query.prog_ids.offset, 16)
        self.assertEqual(query.Query.prog_cnt.offset, 24)

    def test_diagnostic_targets_leaf_not_slice(self):
        self.assertEqual(query.target_path(["--diagnostic", "mailpdfdiag1796837696.slice"]),
                         "mailpdfdiag1796837696.slice/mailpdfdiag1796837696.service")
        for args in [["--diagnostic", "../foo.slice"], ["--diagnostic", "mailpdfdiag123.slice"],
                     ["--diagnostic", "mailpdfdiag1796837696.service"]]:
            with self.assertRaises(RuntimeError):
                query.target_path(args)

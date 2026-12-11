# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import hashlib
import importlib.util
import json
import pathlib
import unittest

spec = importlib.util.spec_from_file_location("leaf", pathlib.Path(__file__).with_name("commercial-pdf-storage-leaf.py"))
leaf = importlib.util.module_from_spec(spec)
spec.loader.exec_module(leaf)


class LeafGateTest(unittest.TestCase):
    def test_exact_invocation_and_permit(self):
        permit = json.dumps({"binding": {"reviewId": "a"*64}, "expiresAt": 2000}).encode()
        gate = {"pid": 42, "invocation": "b"*32, "reviewId": "a"*64, "expiresAt": 2000,
                "permitSha256": hashlib.sha256(permit).hexdigest()}
        self.assertEqual(leaf.validate_gate(gate, 42, "b"*32, permit, 1000), 2000)
        for key, value in [("pid", 43), ("invocation", "c"*32), ("reviewId", "d"*64), ("expiresAt", 2001), ("permitSha256", "0"*64)]:
            with self.assertRaises(ValueError):
                leaf.validate_gate(dict(gate, **{key: value}), 42, "b"*32, permit, 1000)
        with self.assertRaises(ValueError):
            leaf.validate_gate(gate, 42, "b"*32, permit, 2000)
        with self.assertRaises(ValueError):
            leaf.validate_gate(gate, 43, "b"*32, permit, 1000)
        with self.assertRaises(ValueError):
            leaf.validate_gate(gate, 42, "c"*32, permit, 1000)

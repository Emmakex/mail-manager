# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import unittest
from commercial_pdf_dns_review import validate, choose
class DnsReviewTest(unittest.TestCase):
    host="example.com"
    def test_exact_snapshot(self):
        snap={"host":self.host,"addresses":["8.8.8.8","1.1.1.1"]}
        self.assertEqual(choose(self.host,snap,"8.8.8.8"),"8.8.8.8")
        with self.assertRaises(ValueError):choose(self.host,snap,"9.9.9.9")
        with self.assertRaises(ValueError):choose("other.example.com",snap,"8.8.8.8")
    def test_reject_unsafe_and_empty(self):
        for values in ([],["127.0.0.1"],["10.0.0.1"],["8.8.8.8","169.254.1.1"],["224.0.0.1"],["::1"],["8.8.8.8"]*33):
            with self.subTest(values=values),self.assertRaises(ValueError):validate(self.host,values)
        with self.assertRaises(ValueError):validate("https://example.com",["8.8.8.8"])
    def test_stable_order(self):
        self.assertEqual(validate(self.host,["8.8.8.8","1.1.1.1","8.8.8.8"]),["1.1.1.1","8.8.8.8"])

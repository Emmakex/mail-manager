# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import unittest
from owner_edge_diagnostic import diffs,label
class DiagnosticTest(unittest.TestCase):
    def test_group_only(self):
        self.assertEqual(list(diffs({"group":"group1"},{"group":"group2"})),[(("group",),"GENERATED_GROUP_RENUMBERED")])
    def test_secret_values_not_reported(self):
        self.assertEqual(list(diffs({"credential":"private-a"},{"credential":"private-b"})),[(("credential",),"VALUE_CHANGED")])
        self.assertEqual(label("credential"),"<key>")
    def test_structure_is_not_a_rename(self):
        self.assertEqual(list(diffs({"group":"group1"},{"group":None})),[(("group",),"TYPE_CHANGED")])
if __name__=="__main__":unittest.main()

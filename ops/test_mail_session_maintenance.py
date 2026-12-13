# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import runpy
import pathlib
import unittest

mod=runpy.run_path(str(pathlib.Path(__file__).with_name("ovh-mail-session-policy.py")))
allow=mod["allowed_route"]
verify=mod["verify_no_owner_roles"]
REALM=mod["REALM"]
TARGET="12345678-1234-4234-8234-123456789abc"

class SessionMaintenanceTests(unittest.TestCase):
    def test_exact_write_boundary(self):
        self.assertTrue(allow("PUT",REALM,TARGET))
        self.assertTrue(allow("PUT",REALM+"/clients/"+TARGET,TARGET))
        for path in (REALM+"/clients",REALM+"/clients/"+TARGET+"/optional-client-scopes", "/admin/realms/master","/admin/realms/smm",REALM+"/users/"+TARGET):
            self.assertFalse(allow("PUT",path,TARGET))
        self.assertFalse(allow("DELETE",REALM,TARGET))
        self.assertFalse(allow("POST",REALM,TARGET))
        self.assertFalse(allow("GET","/admin/realms/master",TARGET))
    def test_owner_mappings(self):
        def clean(method,path):
            return 200,[] if "/groups?" in path else {}
        verify(clean,TARGET)
        for groups,mappings in (([{}],{}),([],{"realmMappings":[{}]}),([],{"clientMappings":{"realm-management":{}}})):
            def changed(method,path):
                return 200,groups if "/groups?" in path else mappings
            with self.assertRaises(ValueError):verify(changed,TARGET)

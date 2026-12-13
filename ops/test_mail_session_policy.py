# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import unittest
from unittest.mock import patch
from copy import deepcopy
from mail_session_policy import plan,apply_reviewed,REALM,FIELDS,KEYS

class SessionPolicyTest(unittest.TestCase):
    def setUp(self):
        self.realm=dict(zip(FIELDS,(1800,36000,0,0)))
        self.realm["accessTokenLifespan"]=300
        self.client={"id":"fixture","attributes":{"pkce.code.challenge.method":"S256"}}
        self.writes=[]
    def read(self,*args):
        return deepcopy(self.realm),deepcopy(self.client)
    def admin(self,method,path,data):
        self.writes.append((method,path,deepcopy(data)))
        if path==REALM:self.realm.update(data)
        else:self.client=deepcopy(data)
        return 204,None
    def test_exact_plan_and_order(self):
        with patch("mail_session_policy.read_policy",side_effect=self.read):
            p=plan(self.admin,"",{})
            self.assertEqual(p["afterRealm"],dict(zip(FIELDS,(86400,604800,1800,36000))))
            self.assertTrue(apply_reviewed(self.admin,"",{},p))
            self.assertEqual([x[1] for x in self.writes],[REALM+"/clients/fixture",REALM])
            self.assertEqual(self.client["attributes"]["pkce.code.challenge.method"],"S256")
    def test_drift_rejected_before_write(self):
        with patch("mail_session_policy.read_policy",side_effect=self.read):
            p=plan(self.admin,"",{})
            self.realm[FIELDS[0]]=3600
            with self.assertRaises(ValueError):apply_reviewed(self.admin,"",{},p)
            self.assertEqual(self.writes,[])
    def test_existing_override_denied(self):
        with patch("mail_session_policy.read_policy",side_effect=self.read):
            self.client["attributes"][KEYS[0]]="60"
            with self.assertRaises(ValueError):plan(self.admin,"",{})
            self.assertEqual(self.writes,[])

# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import unittest
from unittest.mock import patch
from copy import deepcopy
from mail_session_policy import plan,apply_reviewed,rollback_reviewed,REALM,FIELDS,KEYS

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
        if path==REALM:
            for attr,field in zip(KEYS,FIELDS[:2]):
                if int(self.client["attributes"].get(attr,0))>data[field]:
                    return 400,None
            self.realm.update(data)
        else:
            for attr,field in zip(KEYS,FIELDS[:2]):
                if int(data["attributes"].get(attr) or 0)>self.realm[field]:
                    return 400,None
            # Match Keycloak 26.8.2: absent keys stay unchanged, empty/null
            # values explicitly remove attributes.
            attrs=deepcopy(self.client["attributes"])
            for key,value in data["attributes"].items():
                if value is None or value.strip()=="":attrs.pop(key,None)
                else:attrs[key]=value
            self.client=deepcopy(data)
            self.client["attributes"]=attrs
        return 204,None
    def test_exact_plan_and_order(self):
        with patch("mail_session_policy.read_policy",side_effect=self.read):
            p=plan(self.admin,"",{})
            self.assertEqual(p["afterRealm"],dict(zip(FIELDS,(86400,604800,1800,36000))))
            self.assertTrue(apply_reviewed(self.admin,"",{},p))
            self.assertEqual([x[1] for x in self.writes],[REALM,REALM+"/clients/fixture"])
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

    def test_exact_rollback_and_idempotence(self):
        with patch("mail_session_policy.read_policy",side_effect=self.read):
            p=plan(self.admin,"",{})
            apply_reviewed(self.admin,"",{},p)
            self.assertTrue(rollback_reviewed(self.admin,"",{},p))
            self.assertEqual([x[1] for x in self.writes][-2:],[REALM+"/clients/fixture",REALM])
            self.assertEqual(plan(self.admin,"",{}),p)
            self.assertTrue(rollback_reviewed(self.admin,"",{},p))
            self.assertEqual(len(self.writes),4)
    def test_partial_realm_update_rollback(self):
        with patch("mail_session_policy.read_policy",side_effect=self.read):
            p=plan(self.admin,"",{})
            self.realm.update(p["afterRealm"])
            self.assertTrue(rollback_reviewed(self.admin,"",{},p))
            self.assertEqual([x[1] for x in self.writes],[REALM])
    def test_rollback_unknown_state_rejected(self):
        with patch("mail_session_policy.read_policy",side_effect=self.read):
            p=plan(self.admin,"",{})
            self.realm[FIELDS[0]]=9999
            with self.assertRaises(ValueError):rollback_reviewed(self.admin,"",{},p)
            self.assertEqual(self.writes,[])

    def test_omitting_attribute_does_not_remove_it(self):
        with patch("mail_session_policy.read_policy",side_effect=self.read):
            p=plan(self.admin,"",{})
            apply_reviewed(self.admin,"",{},p)
            payload=deepcopy(self.client)
            for k in KEYS:del payload["attributes"][k]
            self.admin("PUT",REALM+"/clients/fixture",payload)
            self.assertEqual({k:self.client["attributes"][k] for k in KEYS},p["afterClient"])
            self.assertTrue(rollback_reviewed(self.admin,"",{},p))
            self.assertEqual(plan(self.admin,"",{}),p)

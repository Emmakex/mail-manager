# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import importlib.util
import json
import pathlib
import stat
import tempfile
import unittest

spec=importlib.util.spec_from_file_location("mail_realm",pathlib.Path(__file__).resolve().parents[1]/"ops"/"prepare-mail-realm.py")
realm=importlib.util.module_from_spec(spec)
spec.loader.exec_module(realm)
ORIGIN="https://mail.example.invalid"
CALLBACK="https://chatgpt.com/connector/oauth/mail-ci-fixture"

class MailRealmTest(unittest.TestCase):
    def test_exact_urls_and_no_access(self):
        plan=realm.public_plan(ORIGIN,CALLBACK)
        self.assertEqual(plan["resource"],ORIGIN+"/mcp/mail-manager")
        self.assertEqual(plan["issuer"],ORIGIN+"/realms/mail-manager")
        self.assertEqual(plan["scope"],"mail:read")
        self.assertFalse(plan["mailboxAccess"])
        self.assertFalse(plan["sendingEnabled"])
        for bad in [CALLBACK+"*",CALLBACK+"/",CALLBACK+"?a=1","https://chatgpt.com/connector/oauth/","https://evil.invalid/connector/oauth/mail"]:
            with self.assertRaises(ValueError): realm.public_plan(ORIGIN,bad)
        for bad in ["http://mail.example.invalid",ORIGIN+"/",ORIGIN+"/x",ORIGIN+":8443",ORIGIN+"?x=1","https://a@b.invalid"]:
            with self.assertRaises(ValueError): realm.public_plan(bad,CALLBACK)

    def test_isolated_claims_and_credentials(self):
        package=realm.make_package(ORIGIN,CALLBACK)
        r=package["mail-manager-realm.json"]
        rp,rs=r["clients"]
        policy=package["resource-policy.json"]
        introspection=package["introspection.json"]
        self.assertEqual(r["realm"],"mail-manager")
        self.assertFalse(r["registrationAllowed"])
        self.assertTrue(r["bruteForceProtected"])
        self.assertEqual(policy["subject"],r["users"][0]["id"])
        self.assertEqual(policy["clientId"],rp["clientId"])
        self.assertEqual(policy["resource"],rs["clientId"])
        self.assertEqual(rs["clientId"],rs["attributes"]["resource_url"])
        self.assertEqual(rs["clientId"],introspection["clientId"])
        self.assertEqual(rp["redirectUris"],[CALLBACK])
        self.assertEqual(rp["attributes"]["pkce.code.challenge.method"],"S256")
        self.assertEqual(rp["optionalClientScopes"],["mail:read"])
        self.assertEqual(rp["protocolMappers"][0]["protocolMapper"],"oidc-sub-mapper")
        self.assertEqual(r["clientScopes"][0]["protocolMappers"][0]["config"]["included.client.audience"],policy["resource"])
        self.assertTrue(rp["standardFlowEnabled"])
        self.assertFalse(rs["standardFlowEnabled"])
        for client in (rp,rs):
            for flag in ("publicClient","directAccessGrantsEnabled","implicitFlowEnabled","serviceAccountsEnabled"):
                self.assertFalse(client[flag])
            self.assertEqual(client["defaultClientScopes"],[])
        self.assertEqual(rp["secret"],package["chatgpt-client.json"]["clientSecret"])
        self.assertEqual(rs["secret"],introspection["clientSecret"])
        self.assertEqual(len({rp["secret"],rs["secret"],package["owner-login.json"]["password"]}),3)
        self.assertNotEqual(policy["subject"],realm.make_package(ORIGIN,CALLBACK)["resource-policy.json"]["subject"])

    def test_private_files_and_no_overwrite(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp)/"candidate"
            realm.write_private_package(root,ORIGIN,CALLBACK)
            self.assertEqual(stat.S_IMODE(root.stat().st_mode),0o700)
            for path in root.iterdir():
                self.assertEqual(stat.S_IMODE(path.stat().st_mode),0o600)
                json.loads(path.read_text())
            before=(root/"resource-policy.json").read_bytes()
            with self.assertRaises(FileExistsError): realm.write_private_package(root,ORIGIN,CALLBACK)
            self.assertEqual(before,(root/"resource-policy.json").read_bytes())

if __name__=="__main__": unittest.main()

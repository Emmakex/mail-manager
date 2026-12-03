# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import hashlib
import unittest
from urllib.parse import urlsplit, parse_qs
from owner_google_oidc import GoogleOwnerLogin, opaque, b64, AUTH, LOGIN_TTL, verified_identity

CONFIG={"client_id":"test-client.apps.googleusercontent.com","client_secret":"synthetic-secret",
        "redirect_uri":"https://owner.example.invalid/auth/google/callback","owner_subject":"owner-test"}
NOW=1700000000
ACCESS="synthetic-access-token"

class GoogleOwnerLoginTests(unittest.TestCase):
    def fixture(self):
        browser=opaque()
        clock=[NOW]
        claims={"iss":"https://accounts.google.com","aud":CONFIG["client_id"],"sub":"owner-test",
                "email_verified":True,"iat":NOW,"exp":NOW+3600,"auth_time":NOW-120,
                "at_hash":b64(hashlib.sha256(ACCESS.encode()).digest()[:16])}
        calls=[]
        def exchange(config,code,verifier):
            calls.append((code,verifier))
            return claims,ACCESS
        login=GoogleOwnerLogin(CONFIG,clock=lambda:clock[0],exchange=exchange)
        url=login.start(browser)
        q={k:v[0] for k,v in parse_qs(urlsplit(url).query).items()}
        claims["nonce"]=q["nonce"]
        return login,browser,q,claims,calls,clock,url

    def test_exact_login_and_no_replay(self):
        login,browser,q,claims,calls,clock,url=self.fixture()
        self.assertTrue(url.startswith(AUTH+"?"))
        self.assertEqual(q["scope"],"openid email")
        self.assertEqual(q["code_challenge_method"],"S256")
        self.assertNotIn(CONFIG["client_secret"],url)
        result=login.finish(browser,q["state"],"synthetic-code","https://accounts.google.com")
        self.assertEqual(result["subject"],"owner-test")
        self.assertEqual(result["authenticatedAt"],(NOW-120)*1000)
        self.assertEqual(result["expiresAt"],(NOW+900)*1000)
        self.assertEqual(q["code_challenge"],b64(hashlib.sha256(calls[0][1].encode()).digest()))
        self.assertNotIn(ACCESS,str(result))
        with self.assertRaises(ValueError):
            login.finish(browser,q["state"],"synthetic-code","https://accounts.google.com")
        self.assertEqual(len(calls),1)

    def test_wrong_state_browser_issuer_never_exchanges(self):
        login,browser,q,claims,calls,clock,url=self.fixture()
        for b,s,i in ((opaque(),q["state"],"https://accounts.google.com"),
                      (browser,opaque(),"https://accounts.google.com"),
                      (browser,q["state"],"https://example.invalid")):
            with self.assertRaises(ValueError):
                login.finish(b,s,"synthetic-code",i)
        self.assertEqual(calls,[])

    def test_expired_login_never_exchanges(self):
        login,browser,q,claims,calls,clock,url=self.fixture()
        clock[0]+=LOGIN_TTL
        with self.assertRaises(ValueError):
            login.finish(browser,q["state"],"synthetic-code","https://accounts.google.com")
        self.assertEqual(calls,[])

    def test_invalid_claims_consume_challenge(self):
        for changed in ({"sub":"wrong"},{"aud":"wrong"},{"azp":"wrong"},{"email_verified":False},
                        {"nonce":opaque()},{"auth_time":None},{"auth_time":NOW+1},
                        {"iat":NOW-LOGIN_TTL-1},{"exp":NOW},{"at_hash":"wrong"}):
            with self.subTest(changed=changed):
                login,browser,q,claims,calls,clock,url=self.fixture()
                claims.update(changed)
                with self.assertRaises(ValueError):
                    login.finish(browser,q["state"],"synthetic-code","https://accounts.google.com")
                with self.assertRaises(ValueError):
                    login.finish(browser,q["state"],"synthetic-code","https://accounts.google.com")
                self.assertEqual(len(calls),1)

    def test_old_google_auth_time_is_not_refreshed_by_login(self):
        login,browser,q,claims,calls,clock,url=self.fixture()
        claims["auth_time"]=NOW-7200
        result=login.finish(browser,q["state"],"synthetic-code","https://accounts.google.com")
        self.assertEqual(result["authenticatedAt"],(NOW-7200)*1000)

    def test_callback_and_owner_configuration_strict(self):
        for patch in ({"redirect_uri":"http://owner.example.invalid/auth/google/callback"},
                      {"redirect_uri":"https://owner.example.invalid/auth/google/callback?x=1"},
                      {"owner_subject":"owner@example.invalid"},{"client_id":"wrong"}):
            with self.assertRaises(ValueError):
                GoogleOwnerLogin({**CONFIG,**patch})

if __name__=="__main__":
    unittest.main()

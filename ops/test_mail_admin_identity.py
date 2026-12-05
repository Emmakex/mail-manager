# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import base64
import hashlib
import json
import unittest
from mail_admin_identity import verify_admin_identity

def enc(v):
    return base64.urlsafe_b64encode(json.dumps(v).encode()).decode().rstrip("=")

class AdminIdentityTests(unittest.TestCase):
    def setUp(self):
        self.target="12345678-1234-4234-8234-123456789abc"
        self.access="fixture.access.token"
        self.issuer="https://localhost:18443/realms/master"
        self.claims={"iss":self.issuer,"azp":"admin-cli"}
        self.identity={"sub":self.target,"aud":"admin-cli","azp":"admin-cli","iss":self.issuer,
                       "iat":1000,"exp":1300,"at_hash":base64.urlsafe_b64encode(hashlib.sha256(self.access.encode()).digest()[:16]).decode().rstrip("=")}
    def verify(self,**changes):
        identity=dict(self.identity,**changes)
        return verify_admin_identity({"access_token":self.access,"id_token":enc({"alg":"RS256"})+"."+enc(identity)+".fixture"},self.claims,self.target,1000)
    def test_lightweight_token(self):
        self.assertTrue(self.verify())
    def test_wrong_identity(self):
        with self.assertRaises(ValueError): self.verify(sub="different")
    def test_wrong_hash(self):
        with self.assertRaises(ValueError): self.verify(at_hash="different")
    def test_wrong_client(self):
        with self.assertRaises(ValueError): self.verify(aud="different")
    def test_wrong_issuer(self):
        with self.assertRaises(ValueError): self.verify(iss="https://foreign.invalid")
    def test_expired(self):
        with self.assertRaises(ValueError): self.verify(exp=1000)
    def test_wrong_access_subject(self):
        self.claims["sub"]="different"
        with self.assertRaises(ValueError): self.verify()

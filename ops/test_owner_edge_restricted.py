# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import unittest
import copy
from pathlib import Path
from owner_edge_candidate import HOST,GATEWAY,LOG
from owner_edge_restricted import restricted,without_owner,equivalent_except_owner
class RestrictedEdgeTest(unittest.TestCase):
    def test_exact_peer_on_both_routes(self):
        fragment=Path(__file__).with_name("mail-owner-routes.caddy.example").read_text()
        live=HOST+" { "+LOG+" "+GATEWAY+" }"
        out=restricted(live,fragment,"8.8.8.8")
        self.assertEqual(out.count("remote_ip 8.8.8.8/32"),2)
        self.assertIn("@owner_review_get {\n        remote_ip 8.8.8.8/32",out)
        self.assertIn("@owner_review_post {\n        remote_ip 8.8.8.8/32",out)
        self.assertNotIn("handle @owner_review_get {\n        remote_ip",out)
        self.assertNotIn("handle @owner_review_post {\n        remote_ip",out)
        with self.assertRaises(ValueError):
            restricted(live,fragment+"\n@owner_review_get {\n}\n","8.8.8.8")
        with self.assertRaises(ValueError):
            restricted(live,fragment.replace("\n@owner_review_get {","\n@unexpected {"),"8.8.8.8")
        self.assertNotIn("/owner/approve",out)
        for ip in ["127.0.0.1","192.168.1.1","8.8.8.8/24","::1","8.8.8.8\nrespond 200"]:
            with self.assertRaises(ValueError):restricted(live,fragment,ip)
    def test_only_exact_host_is_removed(self):
        r={"match":[{"host":[HOST]}],"handle":[]}
        other={"match":[{"host":["other.invalid"]}],"handle":[]}
        cfg={"apps":{"http":{"servers":{"srv0":{"routes":[r,other]}}}}}
        self.assertEqual(without_owner(cfg)["apps"]["http"]["servers"]["srv0"]["routes"],[other])
        with self.assertRaises(ValueError):without_owner(cfg)
    def config(self,groups=("group1","group1","group2"),owner_group="group9"):
        owner={"match":[{"host":[HOST]}],"terminal":True,"handle":[{"handler":"subroute","routes":[{"group":owner_group,"handle":[{"handler":"static_response","status_code":404}]}]}]}
        other={"match":[{"host":["other.invalid"]}],"terminal":True,"handle":[{"handler":"subroute","routes":[{"group":g,"handle":[{"handler":"static_response","status_code":200+i}]} for i,g in enumerate(groups)]}]}
        return {"apps":{"http":{"servers":{"srv0":{"routes":[other,owner]}}}}}
    def test_bijective_generated_group_rename_only(self):
        a,b=self.config(),self.config(("group5","group5","group6"),"group8")
        self.assertTrue(equivalent_except_owner(a,b))
        self.assertTrue(equivalent_except_owner(a,a))
        self.assertFalse(equivalent_except_owner(a,self.config(("group5","group6","group7"))))
        self.assertFalse(equivalent_except_owner(a,self.config(("group5","group5","group5"))))
        self.assertFalse(equivalent_except_owner(a,self.config(("group1","group1","custom"))))
        self.assertFalse(equivalent_except_owner(a,self.config(("group2","group2","group2"))))
        with self.assertRaises(ValueError):
            equivalent_except_owner(a,self.config(("group5","group5","group6"),"group5"))
    def test_non_group_values_order_and_envelope_remain_exact(self):
        a=self.config()
        b=copy.deepcopy(a)
        b["apps"]["http"]["servers"]["srv0"]["routes"][0]["handle"][0]["routes"][0]["handle"][0]["status_code"]=201
        self.assertFalse(equivalent_except_owner(a,b))
        b=copy.deepcopy(a)
        b["apps"]["http"]["servers"]["srv0"]["routes"].reverse()
        self.assertFalse(equivalent_except_owner(a,b))
        b=copy.deepcopy(a)
        b["apps"]["http"]["servers"]["srv0"]["routes"][1]["terminal"]=False
        self.assertFalse(equivalent_except_owner(a,b))
        b=copy.deepcopy(a)
        b["logging"]={"group":"group1"}
        c=copy.deepcopy(b)
        c["logging"]["group"]="group2"
        self.assertFalse(equivalent_except_owner(b,c))
    def test_unchanged_group_participates_in_bijection(self):
        a=self.config(("group1","group2","group3"))
        b=self.config(("group1","group1","group3"))
        self.assertFalse(equivalent_except_owner(a,b))
    def test_isolated_cli_compare_from_unrelated_directory(self):
        import json,subprocess,sys,tempfile
        script=Path(__file__).resolve().with_name("owner_edge_restricted.py")
        with tempfile.TemporaryDirectory() as tmp:
            before,after=Path(tmp)/"before.json",Path(tmp)/"after.json"
            before.write_text(json.dumps(self.config()))
            after.write_text(json.dumps(self.config(("group5","group5","group6"),"group8")))
            cmd=[sys.executable,"-I","-B",str(script),"compare",str(before),str(after)]
            ok=subprocess.run(cmd,cwd=tmp,capture_output=True,text=True,check=True)
            self.assertIn("ONLY_MAIL_HOST_HANDLER_AND_BIJECTIVE_GROUP_RENAMES_CHANGED",ok.stdout)
            modified=self.config()
            modified["logging"]={"changed":True}
            after.write_text(json.dumps(modified))
            denied=subprocess.run(cmd,cwd=tmp,capture_output=True,text=True)
            self.assertNotEqual(denied.returncode,0)
            self.assertIn("UNRELATED_CADDY_CONFIG_CHANGE_DENIED",denied.stderr)
            self.assertNotIn("ModuleNotFoundError",denied.stderr)
if __name__=="__main__":unittest.main()

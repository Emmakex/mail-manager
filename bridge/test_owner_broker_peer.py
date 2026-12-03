# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import os
import socket
import unittest
from owner_broker_peer import verify_peer

@unittest.skipUnless(hasattr(socket, "SO_PEERCRED"), "Linux Unix peer credentials required")
class PeerTests(unittest.TestCase):
    def test_exact_unprivileged_uid_only(self):
        left,right=socket.socketpair()
        try:
            uid=os.getuid()
            if uid>0:
                verify_peer(left,uid)
            else:
                with self.assertRaises(ValueError):
                    verify_peer(left,uid)
            with self.assertRaises(ValueError):
                verify_peer(left,uid+1)
            with self.assertRaises(ValueError):
                verify_peer(left,0)
        finally:
            left.close()
            right.close()

    def test_tcp_socket_is_not_accepted(self):
        with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as sock:
            with self.assertRaises(ValueError):
                verify_peer(sock,1234)

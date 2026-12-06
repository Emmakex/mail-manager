# Phase 3A — independent Keycloak realm preparation

Copyright (c) 2026 Eduardo Yauri. All rights reserved.

Offline candidate derived from the Social Media Manager confidential client and public realm lessons. The actual Mail Manager public origin and exact connector callback have not been verified. No assumed domain is hardcoded; the operator supplies the canonical HTTPS origin and the exact callback privately. The resource path remains /mcp/mail-manager, matching the status-only resource policy.

The generated realm mail-manager uses a distinct owner, confidential authorization client mail-manager-chatgpt and confidential introspection client whose client ID is the exact resource URI. The audience mapper targets that ID. A direct subject mapper preserves the prebound owner ID without unrelated default scopes. Only mail:read, authorization code and S256 are enabled; direct grants, implicit flow, self-registration and service accounts are disabled. The placeholder owner email is not a recovery mechanism.

The offline generator never imports or contacts Keycloak. For an owner-confirmed origin only, use:

    python3 ops/prepare-mail-realm.py plan --origin https://mail.example.invalid

The hostname is synthetic. The exact callback is entered privately via a non-echoing prompt. The prepare mode creates a new 0700 directory under the operator home, refuses overwriting, and writes 0600 files. The realm import file contains plaintext initial credentials; protect it and review removal after a certified import. Do not copy secrets, callback identifiers or private configuration into Git, chat or logs. No real credentials generated in this PR.

The pure authorization-entry gate carries forward early resource rejection and optional ui_locales support from Social Media Manager. It rejects duplicate or unknown parameters, alternate callback, missing/wrong resource, non-S256 challenge and any scope other than mail:read. It is not yet attached to an HTTP proxy.

Next gates: run an isolated real Keycloak issuer lab with a synthetic owner and callback. Confirm exact external issuer, token audience, sub, client_id claim, expiry and scope; test authorization code with client_secret_basic and S256, refresh and revocation; verify real authenticated status-only MCP and denial of cross-product tokens. Verify the gateway prevents unknown resource at authorization entry and does not expose admin, introspection or other realms. The Keycloak image/version must be confirmed from the existing reference lab. No production import, Caddy change or sending until reviewed separately. No dependency changes.

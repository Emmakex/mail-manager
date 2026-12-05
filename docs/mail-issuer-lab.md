# Phase 3B — disposable real Keycloak issuer

Copyright (c) 2026 Eduardo Yauri. All rights reserved.

The new GitHub-hosted CI job is restricted to this same-repository recovery PR branch. It launches a disposable Keycloak 26.8.2 container (same version as the SMM issuer lab), resolves the tag to its actual digest and records that digest. The image is not pinned to a previously approved digest. The runner binds TLS only to loopback, uses a generated one-day certificate and generated synthetic credentials, and removes the container and temporary files on exit. No deployment, live secrets, OVH or real callback contacts. start-dev is fixture-only.

The test uses the actual Mail Manager realm generator, a fake public origin and callback, and verified local TLS. It checks issuer metadata, authorization code with S256 and confidential client auth, real introspection through the existing TypeScript adapter, exact client_id/sub/audience/issuer/scope claims, authenticated MCP initialize/tools/list/status, negative subject/client, no SMTP, wrong verifier/resource/client secret, refresh, and revoked refresh rejection. Only redacted checks are printed. The real claim shape is not assumed to be compatible until CI passes. Revoking a refresh token is not asserted to immediately invalidate every access token.

The pure authorization-entry gate has unit coverage but is not mounted in a real HTTPS gateway in this phase. Raw Keycloak may issue a code for an unknown resource and reject it at exchange, as documented in the SMM lab. Early authorization rejection, browser assets, issuer metadata routing, public TLS, real connector discovery/login and separate owner review remain next gates. No production modification or sending.

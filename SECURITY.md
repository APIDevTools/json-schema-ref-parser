# Security Policy

## Reporting a vulnerability

[Report a vulnerability privately on GitHub](https://github.com/APIDevTools/json-schema-ref-parser/security/advisories/new).
If you can't use GitHub, email [apis@jonlu.ca](mailto:apis@jonlu.ca) with `json-schema-ref-parser` in the subject.

Please keep the details out of public issues and pull requests while the maintainer investigates.

## What to include

- The `@apidevtools/json-schema-ref-parser` version and your Node.js or browser version.
- A minimal schema and any files its `$ref` pointers reference.
- The code that reproduces the problem, including parser options and custom resolvers.
- How you supplied the schema (object, file path, or URL) and which inputs an attacker can control.
- What you expected, what happened, and the security impact.

Remove credentials and replace sensitive data and private URLs with examples before sharing.

## Coordinated disclosure

The maintainer will follow up in the same private thread to discuss the impact, any fixes, and when to
share the details publicly.

## Supported versions

Security fixes target the [latest stable release on npm](https://www.npmjs.com/package/@apidevtools/json-schema-ref-parser).
Reports about older versions are welcome. If possible, include whether the latest release is also affected.

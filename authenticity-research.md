# Video authenticity: evidence and product boundaries

Research checked November 5, 2026. WorkRival requires real work and results, but no currently implemented control can guarantee that a video is real, AI-free, or depicts the credited person performing the work.

## What can be checked

- **Creator attestation** records what the uploader says. It is not an independent examination or proof.
- **A file hash** can establish that two sets of bytes match; it cannot prove who made the work or whether AI was used before upload.
- **Content Credentials**, based on the Coalition for Content Provenance and Authenticity (C2PA) standard, can contain signed claims about a file. A verifier can check cryptographic signatures and asset binding. Trust in a signing certificate is a separate decision. Even a valid, trusted signature does not prove the recorded claims are complete or true, that an event happened as shown, or that no AI was used before signing. A missing credential means unknown—not real or fake. [C2PA explainer](https://spec.c2pa.org/specifications/specifications/2.4/explainer/Explainer.html)
- **AI detectors are not proof.** NIST describes video-detector performance as dependent on manipulation type, training data and post-processing; results vary. False positives and negatives are possible. Do not automatically accuse or reject people based on a detector score. [NIST AI 100-4, section 3.2.2.2](https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.100-4.pdf)

## Future no-license-fee option

The open-source `c2patool` and `c2pa-python` libraries can inspect supported content credentials. They do not constitute a complete AI detector. SDK documentation says remote-manifest fetching is enabled by default; a local-only deployment needs explicit settings and isolation. Trust-list selection, certificate and revocation policy, handling files and sidecars securely, format tests, available staff time, and operating costs all require review before integration. Missing credentials, offline checks and failed verification must never be presented as proof of fakery. [C2PA tool usage](https://opensource.contentauthenticity.org/docs/c2patool/docs/usage/) · [SDK settings](https://opensource.contentauthenticity.org/docs/sdk-repos/c2pa-python/docs/context-settings/) · [Python library](https://github.com/contentauth/c2pa-python)

## Release standard

Require and record a clear pledge, preserve a reporting path, and explain limits without a fake verification badge. Before any public launch, establish a real human-review and appeal process with a clear way to remove reported material, and address the current inability to delete stored originals. For a hiring decision, a consent-based live or task-specific demonstration may provide additional evidence; it is not a guarantee against deception. C2PA verification and hashing are not currently implemented.

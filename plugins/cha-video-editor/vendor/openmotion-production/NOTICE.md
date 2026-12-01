# OpenMotion

The scenario definitions, social-platform constraints and platform direction registry are data from shared/scenarios.ts and shared/platform-export.ts. The transcript reader and serializer are shared/transcript.ts. Source revision 05a28737dc8e12da3909219b81eda812c99a112e, nexu-io/openmotion. Distributed under Apache License 2.0 with the accompanying LICENSE. CHA implements the BB project bindings, timeline mapping, user interface and workers.

Step prompts and the locale dictionaries come from shared/scenario-prompts.ts and shared/scenario-prompt-locales.ts. The template formatter is an excerpt of shared/scenarios.ts. CHA uses a local type projection and the native BB composer.

CHA extends transcript word serialization with optional stable source-word IDs.

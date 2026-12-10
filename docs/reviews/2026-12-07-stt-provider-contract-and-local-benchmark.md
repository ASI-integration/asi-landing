# STT provider contract and local benchmark — 2026-12-07

Cloud.ru official model catalog identifies openai/whisper-large-v3 as internal Audio-to-Text. The public API documentation located during this review does not establish a transcription request endpoint, exact request format, response language metadata or limits. Do not infer the network contract solely from the OpenAI-compatible chat API. No request or key usage. Exact model-specific API specification remains a release gate. Sources: https://cloud.ru/docs/foundation-models/ug/topics/overview__available__models ; https://cloud.ru/docs/foundation-models/ug/topics/api-ref__specs ; https://cloud.ru/docs/foundation-models/ug/topics/guides__text-to-speech .

Existing server-local faster-whisper 1.2.1, CPU int8, two threads, offline model paths, synthetic existing RU/EN voice-lab fixtures. Four runs completed without provider calls. No changes to existing model installation or services.

| Local model directory | RU detection / confidence | RU inference seconds | EN detection / confidence | EN inference seconds |
|---|---|---:|---|---:|
| model-base (139 MB) | ru / 0.154; incorrect transcript | 10.010 | en / 0.912; correct sentence | 8.435 |
| model (462 MB) | pl / 0.367; incorrect transcript | 31.072 | en / 0.924; correct sentence | 24.050 |

Model loads 1.514 and 7.676 seconds. Fixture durations verified independently from decoded audio samples: RU 3.7805 seconds, EN 3.287875 seconds. Initial benchmark wave header duration was invalid (48695.681 seconds for both); discard header-derived RTF, retain measured inference timings and decoded durations. Actual inference RTF approximately 2.65/2.57 (base RU/EN), 8.22/7.31 (second model RU/EN). Only two fixtures, no general model quality claim. This specific configuration is not accepted for interactive RU. No unapproved provider fallback. Continue existing protected WSS/PG integration and obtain official STT API contract. No production modification, paid call, demo or new architecture.

# Conversation restoration experiment

Experimental and off by default. Normal builds keep existing behavior.

Normal builds retain existing behavior. To test the unavailable state on a separate disposable profile, run the following from a clean install.

```sh
node build.mjs --scoped-restoration --output-root output/scoped
DATAFOG_EXPECT_SCOPED=1 DATAFOG_TEST_BUILD_ROOT=output/scoped npx playwright test e2e/answers.spec.ts --workers=2
npx vitest run src/conversation-attempt.test.ts
```

The five fixtures exercise actual extension controls, without sending to a provider. The Core tests exercise real WASM with synthetic in-memory persistence and simulated acknowledgments. They do not establish provider delivery or encrypted restart support.

## Why no provider can currently authorize a reveal

| Provider | Observable in the current adapter           | Missing trusted evidence                                                           |
| -------- | ------------------------------------------- | ---------------------------------------------------------------------------------- |
| ChatGPT  | Composer, submit controls, assistant turn   | Authenticated account and a delivery receipt correlated with the submitted message |
| Claude   | Chat input, send button, assistant message  | Account and receipt, including any new thread assignment                           |
| Gemini   | Rich editor and model response              | Account across profile switches and receipt                                        |
| Grok     | Composer and response container             | Account and service acknowledgment                                                 |
| DeepSeek | Textarea, send button and rendered Markdown | Account and acknowledged thread binding                                            |

The current host and selectors in site.ts cannot prove who received a marker. A URL, tab, DOM event or provider text can be copied, edited or recycled. A new thread with no stable ID remains unavailable. The experiment denies chat restore at the background boundary and in VaultHost before whole-answer, single-marker or partial reads. The content script refuses injected show requests. Per-answer reveal and clipboard controls are hidden. The existing extension-only Originals list keeps local access to saved originals, including legacy records, without granting chat access. No existing record is migrated.

## What the SDK can prove

Core WASM and Core FogVault adapter 2.0.0 expose prepareConversationSend, plan.sendIntents, sendIntentStatus, prepareObservedSend, prepareDefinitelyNotSent, conversationForSite, restoreInConversation and restoreReportInConversation. A marker committed before preparing a send works. A pending read fails with conversation_pending. The SDK also accepts reissuing that marker through a separate observed intent in another conversation. A pasted marker must never be sufficient to create that intent.

The isolated ConversationAttempt contract is deliberately **not connected to provider messages**. Its caller would need to own a serialized, one-use issuance capability for newly allocated markers. Preview and cancel do nothing durable. Copy or insertion commits mappings but grants no restoration authority. Only an exact, unchanged, freshly approved insertion in an authenticated stable thread could start a pending attempt. A trusted confirmed delivery for the same attempt, account, provider, document and thread commits once. Definite non-delivery can retire a pending intent. A crash, timeout, ambiguous response or failed commit is never evidence of delivery. Reopening uses Core's conversation lookup and scoped report only. Legacy, copied, reused or unidentified markers receive no new grant.

Before enabling a provider, implement verified account and delivery evidence, durable single-use correlation across tabs and crash recovery, identity reuse checks against committed markers, reuse of an existing logical conversation for later messages, and UI revalidation across asynchronous display and copy. Coordinate restoration-only writes with Core C2. No new retention period or automatic migration is proposed.

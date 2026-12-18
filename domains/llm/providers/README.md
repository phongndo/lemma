# llm.providers

Settings › Providers: connecting a model provider by signing in with a
subscription or pasting an API key, and adding a provider of your own (an
endpoint speaking one of the wire APIs in `CUSTOM_APIS`, such as Ollama or a
company gateway). Adds the `providers` section to `SettingsSections` and its
lists (Connected, Popular, All providers, a search's results, and Custom) to
`SettingsGroups`, the connect, custom-provider, and logout dialogs to
`Layers`, notices to `ComposerNotices` while no provider is set up and while a
sign-in no dialog shows waits on the person, a way to
connect again to `ErrorActions` (in `@lemma/threads`: its click issues the
`llm/ConnectProvider` Command, which a Scene test checks with no models
service, `tests/error-action.test.ts`), the
`LlmActionIds.providers` action ("Log in to a provider…") to `Actions`, and
its row as the default of `ProviderRowPart`
([`@lemma/llm/web`](../contract/src/web/parts.ts)).

| Config  | Default | What it does                                                                                                                                                                                          |
| ------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `logos` | unset   | Custom provider logos an earlier version kept here, by provider id. On start, each moves to its provider (`Models.setLogo`, into the llm plugin's config) unless it has one, and the field is cleared |

## Behavior

- **Sign-ins from any client.** The connect dialog shows and answers the step a
  running sign-in asks (`Models.signIns`, `Models.answerSignIn`), whichever
  client started it. A click beside the dialog does not close it.
- **This page's own sign-in** opens its dialog as it starts, over whichever
  dialog shows. Closing the dialog cancels the login wherever it runs
  (`Models.cancelLogin`).
- **Another client's sign-in** (the CLI, another tab) never opens a dialog of
  itself. While it waits on the person, a notice says so in the composer
  (`ComposerNotices`) and at the top of Providers, with **Open**. Its dialog's
  **Close** and the notice's dismiss leave it running on the host; **Cancel
  sign-in** ends it. The same notice offers this page's own sign-in once
  another dialog took its dialog's place.
- **A browser on another machine.** Paste the address of the page the sign-in
  ended on, which failed to load. The field is open from the start when the app
  is served from another machine. The credentials are stored on the host.
- **Sign in again.** A row names the account and plan its sign-in names. An
  expired sign-in (`ProviderInfo.expired`) offers **Sign in again**. So does a
  failed request in the transcript whose provider is not connected
  (`ErrorActions`).
- **Logging out** forgets Lemma's copy of the key or sign-in. The provider
  honors it until you revoke it there, which the dialog links to.
- **Answers go once.** A key, a text answer, or a choice is sent once: Enter
  or a click again sends nothing while it is on its way. One that did not
  reach the sign-in is reported, and can be sent again. A pasted address that
  did not finish the sign-in says why under its field.
- **Custom providers.** The key never enters config. It answers the new
  provider's `api_key` sign-in, so the host checks and stores it as any key,
  with no connect dialog unless the host refuses it. The key is held only while
  that sign-in runs, so it never answers a later one. While another sign-in
  from this page runs, the provider is added without its key, and a toast says
  so. A provider the host saved but has not listed within a few seconds
  (`ProviderPending`) counts as added: the dialog closes, and a toast says to
  connect it once it shows, as Add again would make a second one. Removing a
  custom provider forgets the key the host stored for it, in
  the same call (`Models.removeCustom`). When the key cannot be forgotten, the
  provider stays and the failure is reported.
- **Dialogs close with what they are about.** The logout dialog closes when
  its provider is no longer listed or connected, as when another client
  removed it.
- **Enter in the search** starts the first unconnected match's sign-in.

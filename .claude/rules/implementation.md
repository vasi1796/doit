# Reviewing a change

- Check the diff against the requested outcome. Keep unrelated formatting
  and refactoring separate from behaviour changes.
- Follow the commands in the root engineering guide. Check the result of
  each command before reporting success. Local hooks may be absent.
- For a change that crosses the API and web client, trace both sides of
  the contract and test an existing client catching up after time offline.
- Include the user-visible effect, evidence, risks and outstanding checks
  in the PR. Distinguish local checks from CI on the published commit.

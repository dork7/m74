# Real issue text is allowed in Resolved issues, with identifiers masked before storage

Phase 1 was synthetic-only. The resolution finder only becomes useful when it holds real past support issues and their resolutions. So the Resolved issue store accepts real issue text. Before any text is stored, embedded or searched, the server masks recognised personal identifiers (vehicle plates, Emirates ID numbers, phone numbers, emails). Case and incident numbers are kept as written: they identify a ticket, and support agents need them to trace a Reference back to its source. What an issue is about survives masking, so similarity search still works, while personal identifiers stay out of SQLite and out of every model. Embedding and any summary run only on local Ollama models; issue text is never sent to a hosted provider.

## Considered Options

- **Keep synthetic-only and have agents rewrite issues by hand.** Rejected: too much manual work, and a single slip-up would let real data in with no safety net.
- **Store text as pasted.** Rejected: puts plates, phone numbers and IDs in a local database that the rest of the portal treats as fictional.

## Consequences

Masking is a pattern check, so identifier formats it doesn't recognise get stored. The README privacy section must say that Resolved issues may hold real text and list which identifier formats are covered. Customer chat and demo rules stay synthetic-only.

Permit application IDs (for example `PSMCD-123456789`) are references, like case numbers, and are kept as written. They do reach the local summary model.

Incident numbers (for example `INC33234`) are references too. They are kept as written and saved with the resolved issue.

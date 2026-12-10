# CM-02: ASI normalized export contract

The existing Live Core is the only persistence/booking pipeline. All eight
sources have a strict ASI-owned offline interchange contract:
Avito, Sutochno, Yandex Travel, Ostrovok, Ozon Travel, Bnovo,
RealtyCalendar, TravelLine.

This is not a vendor API format, an approved partner connection, or a scraper.
Existing independently validated Avito and Sutochno offline wire adapters
remain intact. Sutochno price read is not established by its existing iCal
contract; prices may be imported only from an explicitly supplied normalized
export. The six other wire mappings remain pending official contract evidence.
There is no network transport or credential resolution in this implementation.

## Configuration (trusted server only)

The caller provisions a reviewed source, ASI account, connection, provider
account reference and one-to-one external object-to-property-setup mapping.
For an offline import, access.kind is normalized_export. For future official
read-only access, access.kind is official_read_only and safeAccessRef must be
an ASI vault reference such as vault:cm/approved/connection-A. This validates
only the reference format, not a provider credential or authorization. The
official mode is always refused until a separate reviewed implementation and
owner admission. Do not send actual keys, passwords, bearer tokens or API URLs.

A normalized export must explicitly include format=asi-normalized-export-v1,
source, providerAccountRef and four arrays: objects, bookings, calendar, pricing.
Canonical dates are YYYY-MM-DD, checkout is exclusive, money is integer RUB
kopecks; availability is available/blocked/booked/unknown. No implicit opening
or cancellation is inferred from absent data. Unrecognized fields, duplicate
rows, unmapped objects, invalid dates and negative/fractional minor units fail
the whole normalization before import. Empty sections are allowed explicitly.
This interchange does not carry guest contact/identity data or provider secrets.
The reference format and source status are ASI design choices, not vendor specs.

## Existing server import

runChannelManagerInitialSync supports an internal providerImport argument.
The server must check its existing persisted connection, canonical account and
property, dedicated metadata.cm02SourceId and provider_account_ref against the
reviewed configuration. One property per persisted connection is enforced.
The normalized adapter can read multiple reviewed mappings offline; the
persistence path deliberately requires one mapping. Source-qualified external
IDs avoid accidental ID collisions. The existing scoped sync guard, object/
booking import, reconciliation, availability audit and booking intake are used.
No public route or UI is changed. Calls with no normalized snapshot retain the
previous fail-closed behavior.

Known limitation: current storage has one connection per property/provider;
all five OTA use the legacy storage provider "other". Independent simultaneous
connections to multiple OTA for the same property require explicit source-aware
connection identity and acceptance in CM-03. Do not retag an existing connection
to switch its source, or mix multiple sources in that connection. Live vendor
payload mappings, actual credentials, partner authorization, live synchronization
and write admission are not supplied by this contract. No production migration
or deployment is included.

## Acceptance

Targeted CM-02 tests include all eight sources, four data sections, exact scoped
mapping, source/owner rejection, malformed exports, vault-reference validation,
no writes, and the actual existing Live Core import path with disposable
in-memory persistence. This is offline acceptance, not live API certification.

# Test fixture STIG library

Five benchmarks from the DISA `U_SRG-STIG_Library_October_2026.zip` library. The only change
is the benchmark status date, set to `2000-01-01` in every file.

TIR dates a library by its newest benchmark status date and offers the newest library first
when a boundary is created. The old date keeps this library last in that list, so nobody
gets it by default on an instance that also has a real library.

`boundaryData.ts` zips these files and uploads them when the instance under test does not
have the library yet, then labels it `TEST FIXTURE - not for real use`. Inside the zip each
file gets a `TIR_E2E_` prefix. TIR reuses a stored STIG by its XML filename, so under the
DISA name a real library imported later would share the fixture's copy and its 2000-01-01
date.

To add or update a benchmark, copy the `-xccdf.xml` file from a DISA library here and set the
`date` attribute of its `<status>` element to `2000-01-01`.

The uploaded library is named after a hash of these files and gets its label only after every
benchmark imported. A run reuses a library with the current name and the label. It deletes any
other fixture library, so one from older files or from a failed import is replaced. A test
must remove the boundaries it made in an earlier run before it asks for the library, because a
library that a boundary uses cannot be deleted. The run fails and names the library when a
boundary someone else made still uses it.

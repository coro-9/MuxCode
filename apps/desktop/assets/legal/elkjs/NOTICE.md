# elkjs attribution and source availability

Component: elkjs 0.11.1, the JavaScript distribution of the Eclipse Layout
Kernel. MuxCode's rich diagram renderer uses it through beautiful-mermaid
1.1.3. beautiful-mermaid's MIT license does not replace elkjs's EPL-2.0 license.

The installed `lib/elk.bundled.js` retains these upstream notices:

Copyright (c) 2017 Kiel University and others.
Copyright (c) 2021 Kiel University and others.

This program and the accompanying materials are made available under the terms
of the Eclipse Public License 2.0, available at
https://www.eclipse.org/legal/epl-2.0/.
SPDX-License-Identifier: EPL-2.0

The accompanying `LICENSE.md` is an unchanged copy of the license supplied with
the installed elkjs 0.11.1 package. Keep upstream notices in the Program and
preserve this license/notice with any distribution containing it.

## How to obtain the source

The source for elkjs is available under EPL-2.0 at
https://github.com/kieler/elkjs/tree/0.11.1. Obtain that exact tag using the
repository's source download or a checkout of tag `0.11.1`, retaining its
license, JavaScript/Java sources, build files and upstream notices.

The package's README explains that building elkjs also requires the Eclipse
Layout Kernel repository at https://github.com/eclipse/elk and the correct ELK
release tag. Use the ELK version/build inputs specified by elkjs tag `0.11.1`
(including `build.gradle`), rather than a floating ELK branch. A bundle or npm
package containing generated JavaScript alone must not be assumed to contain
all preferred source and build inputs.

`source-provenance.json` binds this notice to the inspected installed elkjs
package version, license and bundled JavaScript input. These are input hashes,
not a hash or attestation of a future emitted renderer or installer. No
third-party source archive or runtime binary was downloaded for this repair.

## Required final distribution verification — REL-004 OPEN

EPL-2.0 section 3.1 requires the Program to be made available as Source Code and
a statement explaining how recipients obtain it; section 3.2 governs source
distribution and the license copy; section 3.3 preserves upstream notices.

Before distributing the actual selected package, verify and record the exact
elkjs and ELK source revisions/build inputs corresponding to the emitted
Program, any changes and applicable notices, and a working recipient source
delivery method. If upstream references do not provide the matching source in
a reasonable manner, provide an appropriate matching source delivery alongside
the distribution. Retain the EPL text and applicable warranty/liability terms.
The URL above is a retrieval instruction, not proof that these final duties
have been completed. Matching ELK revision, selected-byte correspondence and
recipient source availability remain UNVERIFIED. The EPL Exhibit A template
does not itself grant a secondary license. No general legal clearance or
public-release approval is asserted.

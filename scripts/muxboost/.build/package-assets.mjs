// scripts/muxboost/package-assets.ts
import { mkdir as mkdir4, readFile as readFile3, writeFile as writeFile4 } from "node:fs/promises";
import { join as join2, resolve as resolve2 } from "node:path";

// apps/desktop/src/main/muxboost/pins.ts
var RUNTIME_VERSION = "b10809";
var RUNTIME_COMMIT = "5266f24da75dc449bd56cbed7addb9c8e4a6a73e";
var ARTIFACT_PINS = {
  "ast-grep": {
    name: "ast-grep",
    version: "0.45.3",
    repo: "ast-grep/ast-grep",
    filename: "app-x86_64-pc-windows-msvc.zip",
    bytes: 14771046,
    sha256: "3751b7d6be7fd39a80df1180ffe7e053903dcf92d3190e5a8336ff1746af9059",
    license: "MIT",
    directory: "tools/ast-grep",
    executable: "ast-grep.exe"
  },
  cpu: {
    name: "llama.cpp CPU",
    version: RUNTIME_VERSION,
    repo: "ggml-org/llama.cpp",
    filename: "llama-b10809-bin-win-cpu-x64.zip",
    bytes: 18407457,
    sha256: "9df3158ed228a641a4b127942d7f459f24c9e13f04682659d05c00c80099b6b5",
    license: "MIT",
    directory: "runtimes/cpu-b10809",
    executable: "llama-server.exe"
  },
  vulkan: {
    name: "llama.cpp Vulkan",
    version: RUNTIME_VERSION,
    repo: "ggml-org/llama.cpp",
    filename: "llama-b10809-bin-win-vulkan-x64.zip",
    bytes: 35221385,
    sha256: "97e50b3ef0cdd2cb4d5afd446a9006b3496bee6c0d0ba7083d32f36075771870",
    license: "MIT",
    directory: "runtimes/vulkan-b10809",
    executable: "llama-server.exe"
  },
  ripgrep: {
    name: "ripgrep",
    version: "15.2.0",
    repo: "BurntSushi/ripgrep",
    filename: "ripgrep-15.2.0-x86_64-pc-windows-msvc.zip",
    bytes: 1789611,
    sha256: "71b2fef860abe467217a538ff31de02f5258807c0129f771846f87bd029aafc5",
    license: "MIT OR Unlicense",
    directory: "tools/ripgrep-15.2.0",
    executable: "ripgrep-15.2.0-x86_64-pc-windows-msvc/rg.exe"
  },
  // Beta.11 Host tools, reviewed 2026-09-12. Downloaded asset bytes and
  // SHA-256 verified at author time against the official release origins.
  fd: {
    name: "fd",
    version: "10.5.0",
    repo: "sharkdp/fd",
    filename: "fd-v10.5.0-x86_64-pc-windows-msvc.zip",
    bytes: 1535063,
    sha256: "a227701b8551c35a9931d9f6da75503cf86d88e182d71fb849a70864c5d57cd7",
    license: "MIT OR Apache-2.0",
    directory: "tools/fd-10.5.0",
    executable: "fd-v10.5.0-x86_64-pc-windows-msvc/fd.exe",
    url: "https://github.com/sharkdp/fd/releases/download/v10.5.0/fd-v10.5.0-x86_64-pc-windows-msvc.zip"
  },
  jq: {
    name: "jq",
    version: "jq-1.8.2",
    repo: "jqlang/jq",
    filename: "jq-windows-amd64.exe",
    bytes: 1035264,
    sha256: "a6fc67fedaf9128a3309a1e2ebb8b986aeccf70122ee46d2cb4849e423f0c627",
    license: "MIT",
    directory: "tools/jq-1.8.2",
    executable: "jq-windows-amd64.exe",
    kind: "exe"
  },
  yq: {
    name: "yq",
    version: "4.53.6",
    repo: "mikefarah/yq",
    filename: "yq_windows_amd64.zip",
    bytes: 5829127,
    sha256: "44806582e2f8c1c586d092fcdb9e78ed48c05e28edaee7371bd3140bafff5989",
    license: "MIT",
    directory: "tools/yq-4.53.6",
    executable: "yq_windows_amd64.exe",
    url: "https://github.com/mikefarah/yq/releases/download/v4.53.6/yq_windows_amd64.zip"
  },
  sqlite: {
    name: "sqlite3",
    version: "3.53.4",
    repo: "",
    filename: "sqlite-tools-win-x64-3530400.zip",
    bytes: 6557792,
    sha256: "f46ee2475de4cbe287e6e5f7d43c838796b14e7379cd216bdbb28d391429f9fc",
    license: "Public-Domain",
    directory: "tools/sqlite-3.53.4",
    executable: "sqlite3.exe",
    url: "https://www.sqlite.org/2026/sqlite-tools-win-x64-3530400.zip"
  }
};

// apps/desktop/src/main/muxboost/artifacts.ts
import { inflateRawSync } from "node:zlib";
import {
  mkdir as mkdir3,
  readFile as readFile2,
  readdir,
  rename as rename3,
  stat as stat2,
  writeFile as writeFile3
} from "node:fs/promises";
import { dirname as dirname3 } from "node:path";
import { createHash as createHash2 } from "node:crypto";

// apps/desktop/src/main/muxboost/owned-paths.ts
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
function assetRoot() {
  if (process.platform !== "win32" || !process.env.LOCALAPPDATA || !isAbsolute(process.env.LOCALAPPDATA))
    throw new Error("MuxBoost requires Windows local application storage.");
  return join(process.env.LOCALAPPDATA, "MuxCode", "MuxBoost");
}
function inside(root, target2) {
  const rel = relative(resolve(root), resolve(target2));
  return rel === "" || !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}
async function owned(root, ...parts) {
  const target2 = resolve(root, ...parts);
  if (!inside(root, target2)) throw new Error("MUXBOOST_PATH");
  let current = target2;
  while (true) {
    try {
      if ((await lstat(current)).isSymbolicLink())
        throw new Error("MUXBOOST_LINK");
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    const parent2 = dirname(current);
    if (parent2 === current) break;
    current = parent2;
  }
  return target2;
}
async function removeOwned(root, ...parts) {
  const target2 = await owned(root, ...parts);
  if (resolve(root) === target2) throw new Error("MUXBOOST_ROOT_DELETE_DENIED");
  await rm(target2, { recursive: true, force: true });
}
async function atomicJson(root, path, value) {
  const target2 = await owned(root, path);
  await mkdir(dirname(target2), { recursive: true });
  const partial = await owned(root, path + ".tmp");
  await writeFile(partial, JSON.stringify(value, null, 2), { mode: 384 });
  await rename(partial, target2);
}
async function shaFile(path, signal) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { signal }))
    hash.update(chunk);
  return hash.digest("hex");
}

// apps/desktop/src/main/muxboost/downloads.ts
import { createWriteStream } from "node:fs";
import { mkdir as mkdir2, open, rename as rename2, stat, statfs, writeFile as writeFile2 } from "node:fs/promises";
import { dirname as dirname2 } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

// apps/desktop/src/main/muxboost/licenses.ts
var RUNTIME_LICENSE = 'MIT License\n\nCopyright (c) 2023-2026 The ggml authors\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files (the "Software"), to deal\nin the Software without restriction, including without limitation the rights\nto use, copy, modify, merge, publish, distribute, sublicense, and/or sell\ncopies of the Software, and to permit persons to whom the Software is\nfurnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all\ncopies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\nIMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\nFITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\nAUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\nLIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\nOUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE\nSOFTWARE.\n';
var PCRE2_LICENSE = 'PCRE2 License\n=============\n\n| SPDX-License-Identifier: | BSD-3-Clause WITH PCRE2-exception |\n|---------|-------|\n\nPCRE2 is a library of functions to support regular expressions whose syntax\nand semantics are as close as possible to those of the Perl 5 language.\n\nReleases 10.00 and above of PCRE2 are distributed under the terms of the "BSD"\nlicence, as specified below, with one exemption for certain binary\nredistributions. The documentation for PCRE2, supplied in the "doc" directory,\nis distributed under the same terms as the software itself. The data in the\ntestdata directory is not copyrighted and is in the public domain.\n\nThe basic library functions are written in C and are freestanding. Also\nincluded in the distribution is a just-in-time compiler that can be used to\noptimize pattern matching. This is an optional feature that can be omitted when\nthe library is built.\n\n\nCOPYRIGHT\n---------\n\n### The basic library functions\n\n    Written by:       Philip Hazel\n    Email local part: Philip.Hazel\n    Email domain:     gmail.com\n\n    Retired from University of Cambridge Computing Service,\n    Cambridge, England.\n\n    Copyright (c) 1997-2007 University of Cambridge\n    Copyright (c) 2007-2024 Philip Hazel\n    All rights reserved.\n\n### PCRE2 Just-In-Time compilation support\n\n    Written by:       Zoltan Herczeg\n    Email local part: hzmester\n    Email domain:     freemail.hu\n\n    Copyright (c) 2010-2024 Zoltan Herczeg\n    All rights reserved.\n\n### Stack-less Just-In-Time compiler\n\n    Written by:       Zoltan Herczeg\n    Email local part: hzmester\n    Email domain:     freemail.hu\n\n    Copyright (c) 2009-2024 Zoltan Herczeg\n    All rights reserved.\n\n### All other contributions\n\nMany other contributors have participated in the authorship of PCRE2. As PCRE2\nhas never required a Contributor Licensing Agreement, or other copyright\nassignment agreement, all contributions have copyright retained by each\noriginal contributor or their employer.\n\n\nTHE "BSD" LICENCE\n-----------------\n\nRedistribution and use in source and binary forms, with or without\nmodification, are permitted provided that the following conditions are met:\n\n* Redistributions of source code must retain the above copyright notices,\n  this list of conditions and the following disclaimer.\n\n* Redistributions in binary form must reproduce the above copyright\n  notices, this list of conditions and the following disclaimer in the\n  documentation and/or other materials provided with the distribution.\n\n* Neither the name of the University of Cambridge nor the names of any\n  contributors may be used to endorse or promote products derived from this\n  software without specific prior written permission.\n\nTHIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"\nAND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE\nIMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE\nARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE\nLIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR\nCONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF\nSUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS\nINTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN\nCONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)\nARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE\nPOSSIBILITY OF SUCH DAMAGE.\n\n\nEXEMPTION FOR BINARY LIBRARY-LIKE PACKAGES\n------------------------------------------\n\nThe second condition in the BSD licence (covering binary redistributions) does\nnot apply all the way down a chain of software. If binary package A includes\nPCRE2, it must respect the condition, but if package B is software that\nincludes package A, the condition is not imposed on package B unless it uses\nPCRE2 independently.\n\nEnd\n';

// apps/desktop/src/main/muxboost/downloads.ts
function allowedDownloadUrl(raw) {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password && (!u.port || u.port === "443") && [
      "huggingface.co",
      "us.aws.cdn.hf.co",
      "eu.aws.cdn.hf.co",
      "cdn-lfs.huggingface.co",
      "cdn-lfs-us-1.huggingface.co",
      "cdn-lfs-eu-1.huggingface.co",
      "cas-bridge.xethub.hf.co",
      "github.com",
      "release-assets.githubusercontent.com",
      "objects.githubusercontent.com",
      "www.sqlite.org"
    ].includes(u.hostname);
  } catch {
    return false;
  }
}
async function officialFetch(url, signal) {
  for (let redirects = 0; redirects <= 6; redirects++) {
    if (!allowedDownloadUrl(url)) throw new Error("DOWNLOAD_ORIGIN_DENIED");
    const response = await fetch(url, {
      redirect: "manual",
      signal,
      credentials: "omit",
      headers: {
        "User-Agent": "MuxCode-MuxBoost/1",
        "Accept-Encoding": "identity"
      }
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const next = response.headers.get("location");
      await response.body?.cancel();
      if (!next) throw new Error("DOWNLOAD_REDIRECT");
      url = new URL(next, url).href;
      continue;
    }
    if (!response.ok || response.status !== 200) {
      await response.body?.cancel();
      throw new Error("DOWNLOAD_HTTP_" + response.status);
    }
    return response;
  }
  throw new Error("DOWNLOAD_REDIRECT_LIMIT");
}
async function downloadPinned(options) {
  const { root, path, bytes, sha256, signal } = options;
  const target2 = await owned(root, path), partial = await owned(root, path + ".partial");
  await mkdir2(dirname2(target2), { recursive: true });
  try {
    const disk = await statfs(dirname2(target2));
    if (disk.bavail * disk.bsize < bytes + 64 * 1024 * 1024)
      throw new Error("DOWNLOAD_DISK_SPACE");
  } catch (e) {
    if (!["ENOSYS", "ENOTSUP"].includes(e.code ?? ""))
      throw e;
  }
  await removeOwned(root, path + ".partial");
  let written = 0;
  try {
    signal.throwIfAborted();
    const response = await officialFetch(options.url, signal);
    const contentLength = Number(response.headers.get("content-length") || 0);
    if (contentLength && contentLength !== bytes || /text\/html|application\/json/i.test(
      response.headers.get("content-type") ?? ""
    )) {
      await response.body?.cancel();
      throw new Error("DOWNLOAD_CONTENT_MISMATCH");
    }
    if (!response.body) throw new Error("DOWNLOAD_EMPTY");
    const counter = new Transform({
      transform(chunk, _encoding, done) {
        written += chunk.length;
        if (written > bytes) return done(new Error("DOWNLOAD_SIZE_LIMIT"));
        options.progress?.(written);
        done(null, chunk);
      }
    });
    await pipeline(
      Readable.fromWeb(response.body),
      counter,
      createWriteStream(partial, { flags: "wx", mode: 384 }),
      { signal }
    );
    if (written !== bytes) throw new Error("DOWNLOAD_SIZE_MISMATCH");
    options.verifying?.();
    signal.throwIfAborted();
    if (options.gguf) {
      const file = await open(partial, "r");
      try {
        const b = Buffer.alloc(4);
        await file.read(b, 0, 4, 0);
        if (b.toString() !== "GGUF") throw new Error("DOWNLOAD_NOT_GGUF");
      } finally {
        await file.close();
      }
    }
    if (await shaFile(partial, signal) !== sha256)
      throw new Error(
        "DOWNLOAD_HASH_MISMATCH: upstream drift or corrupt transfer"
      );
    signal.throwIfAborted();
    await owned(root, path);
    await owned(root, path + ".partial");
    await rename2(partial, target2);
  } catch (e) {
    await removeOwned(root, path + ".partial").catch(() => void 0);
    throw e;
  }
}

// apps/desktop/src/main/muxboost/ast-grep-license.ts
var AST_GREP_LICENSE = 'MIT License\n\nCopyright (c) 2022 Herrington Darkholme\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files (the "Software"), to deal\nin the Software without restriction, including without limitation the rights\nto use, copy, modify, merge, publish, distribute, sublicense, and/or sell\ncopies of the Software, and to permit persons to whom the Software is\nfurnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all\ncopies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\nIMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\nFITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\nAUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\nLIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\nOUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE\nSOFTWARE.\n';

// apps/desktop/src/main/muxboost/tool-licenses.ts
var FD_LICENSE = `MIT License

Copyright (c) 2017-present The fd developers

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;
var JQ_LICENSE = `jq is copyright (C) 2012 Stephen Dolan

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.



jq's documentation (everything found under the docs/ subdirectory in
the source tree) is licensed under the Creative Commons CC BY 3.0
license, which can be found at:

         https://creativecommons.org/licenses/by/3.0/

The documentation website includes a copy of Twitter's Bootstrap and
relies on Bonsai, Liquid templates and various other projects, look
them up for detailed licensing conditions.



jq incorporates David M. Gay's dtoa.c and g_fmt.c, which bear the
following notices:

dtoa.c:
The author of this software is David M. Gay.

Copyright (c) 1991, 2000, 2001 by Lucent Technologies.

Permission to use, copy, modify, and distribute this software for any
purpose without fee is hereby granted, provided that this entire notice
is included in all copies of any software which is or includes a copy
or modification of this software and in all copies of the supporting
documentation for such software.

THIS SOFTWARE IS BEING PROVIDED "AS IS", WITHOUT ANY EXPRESS OR IMPLIED
WARRANTY.  IN PARTICULAR, NEITHER THE AUTHOR NOR LUCENT MAKES ANY
REPRESENTATION OR WARRANTY OF ANY KIND CONCERNING THE MERCHANTABILITY
OF THIS SOFTWARE OR ITS FITNESS FOR ANY PARTICULAR PURPOSE.

g_fmt.c:
The author of this software is David M. Gay.

Copyright (c) 1991, 1996 by Lucent Technologies.

Permission to use, copy, modify, and distribute this software for any
purpose without fee is hereby granted, provided that this entire notice
is included in all copies of any software which is or includes a copy
or modification of this software and in all copies of the supporting
documentation for such software.

THIS SOFTWARE IS BEING PROVIDED "AS IS", WITHOUT ANY EXPRESS OR IMPLIED
WARRANTY.  IN PARTICULAR, NEITHER THE AUTHOR NOR LUCENT MAKES ANY
REPRESENTATION OR WARRANTY OF ANY KIND CONCERNING THE MERCHANTABILITY
OF THIS SOFTWARE OR ITS FITNESS FOR ANY PARTICULAR PURPOSE.



jq uses parts of the open source C library "decNumber", which is distributed
under the following license:


ICU License - ICU 1.8.1 and later

COPYRIGHT AND PERMISSION NOTICE

Copyright (c) 1995-2005 International Business Machines Corporation and others
All rights reserved.

Permission is hereby granted, free of charge, to any person obtaining a
copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, and/or sell copies of the Software, and to permit persons
to whom the Software is furnished to do so, provided that the above
copyright notice(s) and this permission notice appear in all copies of
the Software and that both the above copyright notice(s) and this
permission notice appear in supporting documentation.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF THIRD PARTY RIGHTS. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR
HOLDERS INCLUDED IN THIS NOTICE BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL
INDIRECT OR CONSEQUENTIAL DAMAGES, OR ANY DAMAGES WHATSOEVER RESULTING
FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT,
NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION
WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

Except as contained in this notice, the name of a copyright holder
shall not be used in advertising or otherwise to promote the sale, use
or other dealings in this Software without prior written authorization
of the copyright holder.

--------------------------------------------------------------------------------
All trademarks and registered trademarks mentioned herein are the property of their respective owners.



jv_thread.h is copied from Heimdal's lib/base/heimbase.h and some code
in jv.c is copied from Heimdal's lib/base/dll.c:


Portions Copyright (c) 2016 Kungliga Tekniska H\xF6gskolan
(Royal Institute of Technology, Stockholm, Sweden).
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:

1. Redistributions of source code must retain the above copyright
   notice, this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright
   notice, this list of conditions and the following disclaimer in the
   documentation and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS
FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT,
INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT,
STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED
OF THE POSSIBILITY OF SUCH DAMAGE.



jq uses a modified version of NetBSD implementation strptime(),
which is distributed under the following license:

Copyright (c) 1997, 1998, 2005, 2008 The NetBSD Foundation, Inc.
All rights reserved.

This code was contributed to The NetBSD Foundation by Klaus Klein.
Heavily optimised by David Laight

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:
1. Redistributions of source code must retain the above copyright
   notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright
   notice, this list of conditions and the following disclaimer in the
   documentation and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE NETBSD FOUNDATION, INC. AND CONTRIBUTORS
\`\`AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED
TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR
PURPOSE ARE DISCLAIMED.  IN NO EVENT SHALL THE FOUNDATION OR CONTRIBUTORS
BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.
`;
var YQ_LICENSE = `The MIT License (MIT)

Copyright (c) 2017 Mike Farah

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;
var SQLITE_LICENSE = `SQLite public-domain dedication (https://www.sqlite.org/copyright.html).

All of the code and documentation in SQLite has been dedicated to the public
domain by the authors. All code authors, and representatives of the companies
they work for, have signed affidavits dedicating their contributions to the
public domain, and originals of the signed affidavits are stored in a firesafe
at the main offices of Hwaci. Anyone is free to copy, modify, publish, use,
compile, sell, or distribute the original SQLite code, either in source code
form or as a compiled binary, for any purpose, commercial or non-commercial,
and by any means.

The previous paragraph is a summary of the public-domain dedication recorded
at https://www.sqlite.org/copyright.html. MuxCode ships the unmodified
official sqlite3.exe CLI only; no SQLite source is copied into this repository.
`;

// apps/desktop/src/main/muxboost/artifacts.ts
function entryFilter(id) {
  if (id === "ast-grep") return (p) => p === "ast-grep.exe";
  if (id === "sqlite") return (p) => p === "sqlite3.exe";
  return () => true;
}
function licenseText(id) {
  if (id === "ripgrep") return PCRE2_LICENSE;
  if (id === "ast-grep") return AST_GREP_LICENSE;
  if (id === "fd") return FD_LICENSE;
  if (id === "jq") return JQ_LICENSE;
  if (id === "yq") return YQ_LICENSE;
  if (id === "sqlite") return SQLITE_LICENSE;
  return RUNTIME_LICENSE;
}
function artifactUrl(pin) {
  if (pin.url) return pin.url;
  return `https://github.com/${pin.repo}/releases/download/${pin.version}/${pin.filename}`;
}
function zipEntries(zip) {
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65557); i--)
    if (zip.readUInt32LE(i) === 101010256) {
      end = i;
      break;
    }
  if (end < 0) throw new Error("ARTIFACT_ZIP");
  const count = zip.readUInt16LE(end + 10);
  let pos = zip.readUInt32LE(end + 16), total = 0;
  if (count > 2e3 || count === 65535) throw new Error("ARTIFACT_ZIP_LIMIT");
  const out = [];
  const names = /* @__PURE__ */ new Set();
  for (let n = 0; n < count; n++) {
    if (zip.readUInt32LE(pos) !== 33639248)
      throw new Error("ARTIFACT_ZIP_DIRECTORY");
    const flags = zip.readUInt16LE(pos + 8), compression = zip.readUInt16LE(pos + 10), packed = zip.readUInt32LE(pos + 20), size = zip.readUInt32LE(pos + 24);
    const nameLength = zip.readUInt16LE(pos + 28), extra = zip.readUInt16LE(pos + 30), comment = zip.readUInt16LE(pos + 32), attrs = zip.readUInt32LE(pos + 38), offset = zip.readUInt32LE(pos + 42);
    const path = zip.subarray(pos + 46, pos + 46 + nameLength).toString("utf8");
    pos += 46 + nameLength + extra + comment;
    if (!path || path.includes("\\") || path.startsWith("/") || /[\x00-\x1f:]/.test(path) || path.split("/").some((p) => p === ".." || p === ".") || (attrs >>> 16 & 61440) === 40960 || flags & 1)
      throw new Error("ARTIFACT_ZIP_PATH");
    if (path.endsWith("/")) continue;
    if (names.has(path.toLowerCase()))
      throw new Error("ARTIFACT_ZIP_DUPLICATE");
    names.add(path.toLowerCase());
    total += size;
    if (size > 2e8 || total > 5e8)
      throw new Error("ARTIFACT_ZIP_SIZE");
    if (zip.readUInt32LE(offset) !== 67324752)
      throw new Error("ARTIFACT_ZIP_HEADER");
    const start = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
    const raw = zip.subarray(start, start + packed);
    const data = compression === 0 ? raw : compression === 8 ? inflateRawSync(raw, { maxOutputLength: size + 1 }) : null;
    if (!data || data.length !== size) throw new Error("ARTIFACT_ZIP_CONTENT");
    out.push({
      path,
      data,
      sha256: createHash2("sha256").update(data).digest("hex")
    });
  }
  return out;
}
async function installExeBytes(root, id, data, signal) {
  const pin = ARTIFACT_PINS[id];
  if (pin.kind !== "exe") throw new Error("ARTIFACT_NOT_EXE");
  const staging = pin.directory + ".staging";
  await removeOwned(root, staging);
  signal.throwIfAborted();
  await mkdir3(await owned(root, staging), { recursive: true });
  await writeFile3(await owned(root, staging, pin.executable), data);
  await writeFile3(
    await owned(root, staging, "LICENSE.txt"),
    licenseText(id)
  );
  await atomicJson(root, staging + "/manifest.json", {
    ...pin,
    upstream: pin.url ?? `https://github.com/${pin.repo}`,
    revision: pin.version,
    installedAt: (/* @__PURE__ */ new Date()).toISOString(),
    files: [{ path: pin.executable, sha256: pin.sha256, bytes: pin.bytes }]
  });
  signal.throwIfAborted();
  await removeOwned(root, pin.directory);
  await rename3(await owned(root, staging), await owned(root, pin.directory));
}
var Artifacts = class _Artifacts {
  constructor(root, bundledRoot) {
    this.root = root;
    if (bundledRoot) this.bundled = new _Artifacts(bundledRoot);
  }
  // Display-only readiness. Never consulted by executable()/verifyLocal().
  readiness = /* @__PURE__ */ new Map();
  statusFlights = /* @__PURE__ */ new Map();
  statusEpoch = 0;
  invalidateReadiness() {
    this.statusEpoch++;
    this.readiness.clear();
  }
  cachedStatus(id) {
    const value = this.readiness.get(id);
    return value && Date.now() - value.at < 6e4 ? value.value : void 0;
  }
  status(id) {
    const value = this.cachedStatus(id);
    if (value !== void 0) return Promise.resolve(value);
    const flight = this.statusFlights.get(id);
    if (flight) return flight;
    const epoch = this.statusEpoch;
    const work = this.verify(id).then((value2) => {
      if (epoch === this.statusEpoch) this.readiness.set(id, { value: value2, at: Date.now() });
      return value2;
    }).finally(() => {
      this.statusFlights.delete(id);
    });
    this.statusFlights.set(id, work);
    return work;
  }
  valid = /* @__PURE__ */ new Map();
  bundled;
  async executable(id) {
    if (!await this.verifyLocal(id)) {
      if (this.bundled) return this.bundled.executable(id);
      throw new Error(
        `${ARTIFACT_PINS[id].name} missing or corrupt. Install local tools in MuxBoost.`
      );
    }
    return owned(
      this.root,
      ARTIFACT_PINS[id].directory,
      ARTIFACT_PINS[id].executable
    );
  }
  async verify(id) {
    return await this.verifyLocal(id) || !!(this.bundled && await this.bundled.verify(id));
  }
  /**
   * Reconcile an installed tool directory against verified archive entries:
   * license text, no links, no foreign files, per-file hashes, executable
   * present. Exported surface for hermetic tests; verify() adds the
   * archive-to-pin check on top.
   */
  async verifyZipEntries(id, entries) {
    const pin = ARTIFACT_PINS[id];
    const directory = await owned(this.root, pin.directory);
    const notice = id === "ripgrep" ? "LICENSE-PCRE2" : "LICENSE.txt";
    if (await readFile2(await owned(this.root, pin.directory, notice), "utf8") !== licenseText(id))
      return false;
    const inventory = (await readdir(directory, { recursive: true, withFileTypes: true })).filter((e) => !e.isDirectory()).map((e) => ({
      path: (e.parentPath.slice(directory.length + 1) + (e.parentPath === directory ? "" : "/") + e.name).replace(/\\/g, "/"),
      link: e.isSymbolicLink()
    }));
    if (inventory.some((e) => e.link)) return false;
    if (inventory.some(
      (e) => !["manifest.json", notice].includes(e.path) && !entries.some((f) => f.path === e.path)
    ))
      return false;
    for (const f of entries) {
      const path = await owned(this.root, pin.directory, f.path);
      if (await shaFile(path) !== f.sha256) return false;
    }
    if (!entries.some((e) => e.path === pin.executable)) return false;
    return true;
  }
  async verifyLocal(id) {
    const pin = ARTIFACT_PINS[id];
    try {
      const cached = this.valid.get(id);
      const directory = await owned(this.root, pin.directory);
      const notice = id === "ripgrep" ? "LICENSE-PCRE2" : "LICENSE.txt";
      if (await readFile2(
        await owned(this.root, pin.directory, notice),
        "utf8"
      ) !== licenseText(id))
        return false;
      if (pin.kind === "exe") {
        if (await shaFile(await owned(this.root, pin.directory, pin.executable)) !== pin.sha256)
          return false;
        const names = (await readdir(directory, { withFileTypes: true })).map((e) => e.name).sort();
        if (names.join("\0") !== [pin.executable, "LICENSE.txt", "manifest.json"].sort().join("\0"))
          return false;
        return true;
      }
      const inventory = (await readdir(directory, { recursive: true, withFileTypes: true })).filter((e) => !e.isDirectory()).map((e) => ({
        path: (e.parentPath.slice(directory.length + 1) + (e.parentPath === directory ? "" : "/") + e.name).replace(/\\/g, "/"),
        link: e.isSymbolicLink()
      }));
      if (inventory.some((e) => e.link)) return false;
      if (cached) {
        if (inventory.some(
          (e) => !["manifest.json", notice].includes(e.path) && !cached.some((f) => f.path === e.path)
        ))
          return false;
        let unchanged = true;
        for (const f of cached) {
          const s = await stat2(await owned(this.root, pin.directory, f.path));
          if (`${s.size}:${s.mtimeMs}:${s.ctimeMs}` !== f.fingerprint) {
            unchanged = false;
            break;
          }
        }
        if (unchanged) return true;
      }
      const archive = await owned(
        this.root,
        "runtimes",
        "archives",
        pin.filename
      );
      if ((await stat2(archive)).size !== pin.bytes || await shaFile(archive) !== pin.sha256)
        return false;
      const entries = zipEntries(await readFile2(archive)).filter((e) => entryFilter(id)(e.path));
      if (!await this.verifyZipEntries(id, entries)) return false;
      const verified = [];
      for (const f of entries) {
        const s = await stat2(await owned(this.root, pin.directory, f.path));
        verified.push({
          path: f.path,
          fingerprint: `${s.size}:${s.mtimeMs}:${s.ctimeMs}`
        });
      }
      this.valid.set(id, verified);
      return true;
    } catch {
      this.valid.delete(id);
      return false;
    }
  }
  async install(id, signal) {
    this.invalidateReadiness();
    await Promise.allSettled(this.statusFlights.values());
    try {
      await this.installVerified(id, signal);
    } finally {
      this.invalidateReadiness();
    }
  }
  async installVerified(id, signal) {
    if (await this.verify(id)) return;
    const pin = ARTIFACT_PINS[id];
    const archivePath = `runtimes/archives/${pin.filename}`;
    let archiveValid = false;
    try {
      archiveValid = await shaFile(await owned(this.root, archivePath)) === pin.sha256 && (await stat2(await owned(this.root, archivePath))).size === pin.bytes;
    } catch {
    }
    if (!archiveValid)
      await downloadPinned({
        root: this.root,
        path: archivePath,
        url: artifactUrl(pin),
        bytes: pin.bytes,
        sha256: pin.sha256,
        signal
      });
    const staging = pin.directory + ".staging";
    await removeOwned(this.root, staging);
    if (pin.kind === "exe") {
      const data = await readFile2(await owned(this.root, archivePath));
      await installExeBytes(this.root, id, data, signal);
      this.valid.delete(id);
      if (!await this.verify(id)) throw new Error("ARTIFACT_VERIFY_FAILED");
      return;
    }
    await installZipBytes(
      this.root,
      id,
      await readFile2(await owned(this.root, archivePath)),
      signal
    );
    this.valid.delete(id);
    if (!await this.verify(id)) throw new Error("ARTIFACT_VERIFY_FAILED");
  }
};
async function installZipBytes(root, id, data, signal) {
  const pin = ARTIFACT_PINS[id];
  if (pin.kind === "exe") throw new Error("ARTIFACT_NOT_ZIP");
  const files = zipEntries(data).filter((e) => entryFilter(id)(e.path));
  const staging = pin.directory + ".staging";
  await removeOwned(root, staging);
  for (const f of files) {
    signal.throwIfAborted();
    const path = await owned(root, staging, f.path);
    await mkdir3(dirname3(path), { recursive: true });
    await writeFile3(path, f.data);
  }
  if (id !== "ripgrep")
    await writeFile3(
      await owned(root, staging, "LICENSE.txt"),
      licenseText(id)
    );
  else
    await writeFile3(
      await owned(root, staging, "LICENSE-PCRE2"),
      PCRE2_LICENSE
    );
  await atomicJson(root, staging + "/manifest.json", {
    ...pin,
    upstream: pin.url ?? `https://github.com/${pin.repo}`,
    revision: id === "ripgrep" || id === "ast-grep" || id === "fd" || id === "jq" || id === "yq" || id === "sqlite" ? pin.version : RUNTIME_COMMIT,
    installedAt: (/* @__PURE__ */ new Date()).toISOString(),
    files: files.map(({ path, sha256, data: data2 }) => ({
      path,
      sha256,
      bytes: data2.length
    }))
  });
  signal.throwIfAborted();
  await removeOwned(root, pin.directory);
  await rename3(await owned(root, staging), await owned(root, pin.directory));
}

// scripts/muxboost/packaged-manifest.ts
function packagedArtifactManifest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw Error("Invalid packaged artifact manifest");
  const { installedAt, ...manifest } = input;
  if (typeof installedAt !== "string" || !Number.isFinite(Date.parse(installedAt))) throw Error("Missing artifact provisioning timestamp");
  if (!Array.isArray(manifest.files) || !manifest.files.length) throw Error("Missing artifact file inventory");
  const files = manifest.files.map((file) => {
    if (!file || typeof file !== "object" || typeof file.path !== "string" || !/^[a-f0-9]{64}$/.test(file.sha256) || !Number.isSafeInteger(file.bytes) || file.bytes < 0)
      throw Error("Invalid artifact file identity");
    return { ...file };
  }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { ...manifest, files };
}

// scripts/muxboost/package-assets.ts
var target = resolve2("apps/desktop/muxboost-assets");
var parent = resolve2("apps/desktop");
await removeOwned(parent, "muxboost-assets");
await mkdir4(target, { recursive: true });
for (const [id, pin] of Object.entries(ARTIFACT_PINS)) {
  const from = await owned(assetRoot(), "runtimes/archives", pin.filename), bytes = await readFile3(from);
  if (bytes.length !== pin.bytes || await shaFile(from) !== pin.sha256) throw Error("Missing/corrupt pinned MuxBoost archive: " + id);
  const archive = await owned(target, "runtimes/archives", pin.filename);
  await mkdir4(join2(target, "runtimes/archives"), { recursive: true });
  await writeFile4(archive, bytes, { flag: "wx" });
  const install = pin.kind === "exe" ? installExeBytes : installZipBytes;
  await install(target, id, bytes, new AbortController().signal);
  const manifestPath = await owned(target, pin.directory, "manifest.json");
  await writeFile4(manifestPath, JSON.stringify(packagedArtifactManifest(JSON.parse(await readFile3(manifestPath, "utf8"))), null, 2) + "\n");
}
await writeFile4(join2(target, "THIRD_PARTY_NOTICES.md"), await readFile3("THIRD_PARTY_NOTICES.md"));
await writeFile4(join2(target, "LICENSE-jsdiff.txt"), await readFile3("node_modules/diff/LICENSE"));
var artifacts = new Artifacts(target);
for (const id of Object.keys(ARTIFACT_PINS)) if (!await artifacts.verify(id)) throw Error("Packaged MuxBoost asset verification failed: " + id);
console.log(`MuxBoost: ${Object.keys(ARTIFACT_PINS).length} pinned assets verified and staged; no model weights.`);

"""Verify ELF64 AArch64 shared library structure, DT_NEEDED, exports, and undefined .dynsym symbols."""
import os
import struct
import sys

def parse_elf64(path):
    data = open(path, "rb").read()
    assert data[:4] == b"\x7fELF", f"not ELF: {path}"
    ei_class, ei_data = data[4], data[5]
    assert ei_class == 2 and ei_data == 1, f"expected ELF64 LE: {path}"
    (e_type, e_machine, e_version, e_entry, e_phoff, e_shoff, e_flags,
     e_ehsize, e_phentsize, e_phnum, e_shentsize, e_shnum, e_shstrndx) = struct.unpack_from(
        "<HHIQQQIHHHHHH", data, 16)
    shdrs = [struct.unpack_from("<IIQQQQIIQQ", data, e_shoff + i * e_shentsize) for i in range(e_shnum)]
    shstr = shdrs[e_shstrndx]
    def shname(sh):
        o = shstr[4] + sh[0]
        return data[o:data.index(b"\0", o)].decode("utf-8", "replace")
    secs = {shname(sh): sh for sh in shdrs}

    needed, soname = [], None
    dyn_sh = secs[".dynamic"]
    dstr_sh = secs[".dynstr"]
    dstr_data = data[dstr_sh[4]:dstr_sh[4] + dstr_sh[5]]
    def dstr(idx):
        return dstr_data[idx:dstr_data.index(b"\0", idx)].decode("utf-8", "replace")

    off = dyn_sh[4]
    while True:
        tag, val = struct.unpack_from("<QQ", data, off)
        off += 16
        if tag == 0:
            break
        if tag == 1:
            needed.append(dstr(val))
        elif tag == 14:
            soname = dstr(val)

    ds_sh = secs[".dynsym"]
    defined, undefined = [], []
    for i in range(ds_sh[5] // ds_sh[9]):
        st_name, st_info, st_other, st_shndx, st_value, st_size = struct.unpack_from(
            "<IBBHQQ", data, ds_sh[4] + i * ds_sh[9])
        if st_name == 0:
            continue
        name = dstr(st_name)
        bind = st_info >> 4
        if st_shndx == 0:
            if bind in (1, 2): # GLOBAL or WEAK
                undefined.append((name, bind))
        else:
            if bind in (1, 2):
                defined.append(name)
    return {
        "e_type": e_type,
        "e_machine": e_machine,
        "needed": needed,
        "soname": soname,
        "defined": sorted(set(defined)),
        "undefined": sorted(set(undefined)),
    }

def main():
    so_path = sys.argv[1]
    stub_dir = sys.argv[2]
    is_shared = True
    if "--bin" in sys.argv:
        is_shared = False

    info = parse_elf64(so_path)
    print(f"FILE: {so_path} ({os.path.getsize(so_path)} bytes)")
    print(f"  e_machine={info['e_machine']} (183=AArch64), e_type={info['e_type']} (3=DYN)")
    print(f"  SONAME: {info['soname']}")
    print(f"  DT_NEEDED: {info['needed']}")
    assert info["e_machine"] == 183, "not AArch64!"
    assert "libstdc++.so.6" not in info["needed"], "FORBIDDEN: libstdc++.so.6 in DT_NEEDED!"
    if is_shared:
        assert info["e_type"] == 3, "expected ET_DYN shared object"
        assert "custom_init_jsapis" in info["defined"], "MISSING custom_init_jsapis export!"
        print(f"  DEFINED exports ({len(info['defined'])}): {info['defined']}")

    # Collect all defined symbols from stub libraries on device
    provided = {}
    for fname in os.listdir(stub_dir):
        if ".so" not in fname:
            continue
        p = os.path.join(stub_dir, fname)
        try:
            si = parse_elf64(p)
            for sym in si["defined"]:
                provided.setdefault(sym, []).append(fname)
        except Exception:
            pass

    missing = []
    host_syms = []
    for sym, bind in info["undefined"]:
        if sym == "registerCModuleLoader":
            host_syms.append(sym)
            continue
        if sym in provided:
            continue
        if bind == 2: # WEAK
            continue
        missing.append(sym)

    print(f"  HOST symbols: {host_syms}")
    print(f"  UNDEFINED resolved by stubs: {len(info['undefined']) - len(missing) - len(host_syms)}")
    if missing:
        print(f"  MISSING (UNRESOLVED!) symbols ({len(missing)}): {missing}")
        sys.exit(1)
    else:
        print("  ALL UNDEFINED SYMBOLS RESOLVED OK!")

if __name__ == "__main__":
    main()

export class WasmMemoryError extends RangeError {
}
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const encoder = new TextEncoder();
// Emscripten's emscripten::val ABI reserves handles 1..4. A returned object
// owns its JS properties even after C++ releases each temporary handle.
function values() {
    const entries = [undefined, undefined, null, true, false];
    const refs = [];
    const free = [];
    function put(value) {
        const id = free.pop() ?? entries.length;
        entries[id] = value;
        refs[id] = 1;
        return id;
    }
    function release(id) {
        if (id > 4 && --refs[id] === 0) {
            entries[id] = undefined;
            free.push(id);
        }
    }
    function take(id) {
        const value = entries[id];
        release(id);
        return value;
    }
    return {
        put, take,
        imports: {
            _emval_new_object: () => put({}),
            _emval_new_array: () => put([]),
            _emval_incref(id) { if (id > 4)
                refs[id]++; },
            _emval_decref: release,
            _emval_set_property(object, key, value) {
                Reflect.set(entries[object], entries[key], entries[value]);
            },
        },
    };
}
// This module has a single synchronous thread and no filesystem, environment
// or host callbacks. Fail closed on a trap or any unexpected host operation.
function system(memory, words, bytes) {
    function fail() {
        throw new WebAssembly.RuntimeError("Unexpected RE2 runtime operation");
    }
    const locks = new Map();
    function lock(address, change) {
        const before = locks.get(address);
        if (before === undefined || (change === -1 ? before !== 0 : before < 0))
            fail();
        locks.set(address, before + change);
        return 0;
    }
    return {
        memory, abort: fail, __assert_fail: fail, __cxa_throw: fail, __cxa_allocate_exception: fail,
        __cxa_atexit: fail, _emval_call: fail, setTempRet0: fail, strftime_l: fail,
        emscripten_resize_heap() { throw new WasmMemoryError("RE2 WASM memory exhausted"); },
        emscripten_memcpy_big(dest, src, count) {
            bytes.copyWithin(dest, src, src + count);
        },
        pthread_rwlock_init(address) {
            locks.set(address, 0);
            return 0;
        },
        pthread_rwlock_destroy(address) {
            if (locks.get(address) !== 0)
                fail();
            locks.delete(address);
            return 0;
        },
        pthread_rwlock_rdlock: (address) => lock(address, 1),
        pthread_rwlock_wrlock: (address) => lock(address, -1),
        pthread_rwlock_unlock(address) {
            const depth = locks.get(address);
            if (!depth)
                fail();
            locks.set(address, depth === -1 ? 0 : depth - 1);
            return 0;
        },
        environ_sizes_get(count, size) {
            words[count / 4] = words[size / 4] = 0;
            return 0;
        },
        environ_get(address) {
            words[address / 4] = 0;
            return 0;
        },
        fd_close: fail, fd_seek: fail, fd_write: fail,
    };
}
export function bindings() {
    // The pinned binary imports a fixed 16 MiB memory (256 WASM pages).
    const memory = new WebAssembly.Memory({ initial: 256, maximum: 256 });
    const words = new Uint32Array(memory.buffer);
    const bytes = new Uint8Array(memory.buffer);
    const handles = values();
    const names = new Map();
    const symbols = new Map();
    const methods = new Map();
    let wasm;
    function string(ptr) {
        return decoder.decode(bytes.subarray(ptr, bytes.indexOf(0, ptr)));
    }
    function readString(ptr) {
        const text = decoder.decode(bytes.subarray(ptr + 4, ptr + 4 + words[ptr / 4]));
        wasm.free(ptr);
        return text;
    }
    function register(type, name) {
        names.set(type, string(name));
    }
    function registerView(type, _layout, name) {
        register(type, name);
    }
    function fn(index) {
        return wasm.__indirect_function_table.get(index);
    }
    function method(name) {
        const call = methods.get(name);
        if (!call)
            throw new Error("Missing WrappedRE2 binding: " + name);
        return call;
    }
    const env = {
        ...system(memory, words, bytes),
        ...handles.imports,
        _embind_register_integer: register,
        _embind_register_bool: register,
        _embind_register_float: register,
        _embind_register_std_string: register,
        _embind_register_std_wstring: registerView,
        _embind_register_memory_view: registerView,
        _embind_register_void: register,
        _embind_register_emval: register,
        _embind_register_class(...args) { register(args[0], args[10]); },
        _embind_register_smart_ptr(...args) {
            if (names.get(args[1]) === "WrappedRE2") {
                methods.set("get", fn(args[5]));
                methods.set("delete", fn(args[11]));
            }
        },
        _embind_register_class_constructor(...args) {
            if (names.get(args[0]) === "WrappedRE2")
                methods.set("new", fn(args[4]).bind(null, args[5]));
        },
        _embind_register_class_function(...args) {
            if (names.get(args[0]) !== "WrappedRE2")
                return;
            const name = string(args[1]);
            const context = args[6];
            // Use the registered const member directly for a borrowed input. The
            // ordinary Embind invoker always allocates and copies its string argument.
            methods.set(name, name === "match" ? fn(words[context / 4]) : fn(args[5]).bind(null, context));
        },
        _emval_new_cstring(ptr) {
            // WrappedRE2 uses static strings for the same result keys on every call.
            if (!symbols.has(ptr))
                symbols.set(ptr, string(ptr));
            return handles.put(symbols.get(ptr));
        },
        _emval_take_value(type, ptr) {
            const value = words[ptr / 4];
            switch (names.get(type)) {
                case "int": return handles.put(value | 0);
                case "unsigned long": return handles.put(value);
                case "std::string": return handles.put(readString(value));
                case "emscripten::val": return handles.put(handles.take(value));
                default: throw new Error("Unexpected WrappedRE2 result type: " + names.get(type));
            }
        },
    };
    function connect(instance) {
        wasm = instance.exports;
        wasm.__wasm_call_ctors();
        const construct = method("new");
        const get = method("get");
        const destroy = method("delete");
        const match = method("match");
        const ok = method("ok");
        const error = method("error");
        return {
            compile(source, ignoreCase, multiline, dotAll) {
                const pattern = encoder.encode(source);
                const ptr = wasm.malloc(pattern.length + 5);
                words[ptr / 4] = pattern.length;
                bytes.set(pattern, ptr + 4);
                bytes[ptr + 4 + pattern.length] = 0;
                const handle = construct(ptr, +ignoreCase, +multiline, +dotAll);
                wasm.free(ptr);
                const self = get(handle);
                if (ok(self))
                    return { self, dispose: () => destroy(handle) };
                const reason = readString(error(self));
                destroy(handle);
                return reason;
            },
            // wasm32 libc++ long string = data, byte length, capacity with high bit
            // set. Keep the backing allocation alive through the synchronous scan.
            // The fourth word is the return slot for WrappedRE2::match's emval.
            scan(self, input, length, captures, visit) {
                const view = wasm.malloc(16 + length + 1);
                const index = view / 4;
                const data = view + 16;
                try {
                    encoder.encodeInto(input, bytes.subarray(data, data + length));
                    bytes[data + length] = 0;
                    visit(offset => {
                        // Keep exactly one preceding code point for ^, \A and \b. The
                        // wrapper walks from byte zero to its code-point start argument.
                        let base = offset;
                        if (offset) {
                            do {
                                base--;
                            } while ((bytes[data + base] & 0xc0) === 0x80);
                        }
                        words[index] = data + base;
                        words[index + 1] = length - base;
                        words[index + 2] = 0x80000000 | (length - base + 1);
                        match(view + 12, self, view, offset ? 1 : 0, +captures);
                        const result = handles.take(words[index + 3]);
                        if (offset && result.index >= 0)
                            result.index--;
                        return result;
                    });
                }
                finally {
                    wasm.free(view);
                }
            },
        };
    }
    return { imports: { env, wasi_snapshot_preview1: env }, connect };
}
//# sourceMappingURL=embind.js.map
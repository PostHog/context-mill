// A dotted decorator has no mailbox before @. Match the end of the local
// part so long source lines need no unbounded search for its beginning.
const address = /(?:[\p{L}\p{M}\p{N}!#$%&'*+/=?^_`{|}~-]|"[^"\r\n]+")@[\p{L}\p{N}.-]+\.\p{L}{2,}/u
// Preserve case to distinguish home directories from lowercase API routes.
const home = /(?:^|[^\w.-])\/(?:Users|home)\/|\b[A-Za-z]:[\\/]+[Uu]sers[\\/]+/
const credential =
    /BEGIN .{0,16}PRIVATE KEY|gh[pousr]_[A-Za-z0-9_]{16,}|\bph[xpc][_-]?[a-zA-Z0-9_-]{24,}|Bearer\s+[\w.-]{12,}|\bsk-[A-Za-z0-9_-]{20,}/i

export const sensitive = {
    test: (text: string) => address.test(text) || home.test(text) || credential.test(text),
}

type Listener = (event: { payload: unknown }) => void;

export async function listen(name: string, cb: Listener): Promise<() => void> {
  const register = (window as unknown as { __cr225Listen?: (name: string, cb: Listener) => () => void }).__cr225Listen;
  return register ? register(name, cb) : () => {};
}

export async function once(): Promise<void> {}
export async function emit(): Promise<void> {}

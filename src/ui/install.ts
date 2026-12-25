/** Holds the browser's "install this app" prompt until the person asks for it. */
interface InstallEvent extends Event {
  prompt(): Promise<void>;
}

const listeners = new Set<() => void>();

export const installPrompt = {
  event: null as InstallEvent | null,
  subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  async show(): Promise<void> {
    await this.event?.prompt();
    this.event = null;
    listeners.forEach((l) => l());
  },
};

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt.event = e as InstallEvent;
    listeners.forEach((l) => l());
  });
}

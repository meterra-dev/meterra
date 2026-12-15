"use client";

import { useEffect, useRef } from "react";
import type { BrowserWallet } from "@/lib/wallets";

/** Chooses between the wallets installed in this browser and WalletConnect for phone and desktop wallets. */
export function WalletPicker({
  wallets,
  walletConnect,
  onPick,
  onClose,
}: {
  wallets: BrowserWallet[];
  walletConnect: boolean;
  onPick: (choice: BrowserWallet | "walletconnect") => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      className="wallet-dialog"
      aria-labelledby="wallet-dialog-h"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) ref.current?.close();
      }}
    >
      <div className="wallet-dialog-body">
        <h2 id="wallet-dialog-h">Connect a wallet</h2>
        {wallets.length === 0 && <p className="slab-help">No wallet found in this browser.</p>}
        <ul className="wallet-choices">
          {wallets.map((w) => (
            <li key={w.id}>
              <button type="button" className="wallet-choice" onClick={() => onPick(w)}>
                {w.icon ? <img src={w.icon} alt="" width={28} height={28} /> : <span className="wallet-choice-blank" aria-hidden="true" />}
                <span>{w.name}</span>
              </button>
            </li>
          ))}
          {walletConnect && (
            <li>
              <button type="button" className="wallet-choice" onClick={() => onPick("walletconnect")}>
                <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
                  <rect width="28" height="28" rx="8" fill="#3B99FC" />
                  <path
                    d="M8.6 10.9c3-2.9 7.8-2.9 10.8 0l.4.3a.4.4 0 0 1 0 .5l-1.2 1.2a.2.2 0 0 1-.3 0l-.5-.5a5.4 5.4 0 0 0-7.6 0l-.5.5a.2.2 0 0 1-.3 0L8.2 11.7a.4.4 0 0 1 0-.5zm13.4 2.5 1.1 1.1a.4.4 0 0 1 0 .5l-4.9 4.8a.4.4 0 0 1-.5 0l-3.5-3.4a.1.1 0 0 0-.2 0l-3.5 3.4a.4.4 0 0 1-.5 0L5 15a.4.4 0 0 1 0-.5l1.1-1.1a.4.4 0 0 1 .5 0l3.5 3.4a.1.1 0 0 0 .2 0l3.5-3.4a.4.4 0 0 1 .5 0l3.5 3.4a.1.1 0 0 0 .2 0l3.5-3.4a.4.4 0 0 1 .5 0z"
                    fill="#fff"
                  />
                </svg>
                <span>
                  WalletConnect
                  <small>Scan with a phone wallet, or open one on this device</small>
                </span>
              </button>
            </li>
          )}
        </ul>
        {wallets.length === 0 && !walletConnect && (
          <p className="slab-help">Install a wallet such as MetaMask or Rabby, then reload this page.</p>
        )}
        <div className="action-line" style={{ marginTop: 18 }}>
          <button type="button" className="pill pill-quiet pill-small" onClick={() => ref.current?.close()}>
            Cancel
          </button>
        </div>
      </div>
    </dialog>
  );
}

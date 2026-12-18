import type { OfferView, Snapshot } from "@shared/types";
import { Modal } from "./Modal";

function offerKindLabel(offer: OfferView): string {
  return offer.kind === "keyless" ? "keyless · no signup" : "free tier · your own key";
}

function OfferCard({ offer }: { offer: OfferView }) {
  return (
    <article className={`offer-card ${offer.configured ? "offer-card-on" : ""}`}>
      <header className="offer-head">
        <div>
          <b>{offer.name}</b>
          <span className="offer-kind">{offerKindLabel(offer)}</span>
        </div>
        <span className={`pill ${offer.configured ? "pill-free-on" : "pill-state-idle"}`}>
          {offer.configured ? "configured on this PC" : "not configured"}
        </span>
      </header>

      {offer.models.length > 0 && (
        <div className="offer-models">
          {offer.models.slice(0, 8).map((model) => (
            <span className="offer-model" key={model}>
              {model}
            </span>
          ))}
          {offer.models.length > 8 && (
            <span className="offer-model offer-model-more">+{offer.models.length - 8} more</span>
          )}
        </div>
      )}

      {offer.limits && (
        <p className="offer-line">
          <span className="eyebrow">LIMITS</span> {offer.limits}
        </p>
      )}
      <p className="offer-notes">{offer.notes}</p>

      {offer.envVars && offer.envVars.length > 0 && (
        <div className="offer-env">
          <span className="eyebrow">SET IN .env ON THIS PC</span>
          <div className="offer-env-list">
            {offer.envVars.map((name) => (
              <code key={name}>{name}</code>
            ))}
          </div>
          {offer.baseUrl && (
            <div className="offer-env-hint">
              OPENAI_BASE_URL=<code>{offer.baseUrl}</code>
            </div>
          )}
        </div>
      )}

      <footer className="offer-links">
        {offer.signup ? (
          <a className="btn tiny primary" href={offer.signup} target="_blank" rel="noreferrer noopener">
            SIGN UP YOURSELF ↗
          </a>
        ) : (
          <span className="offer-nokey">no account needed</span>
        )}
        <a className="btn tiny ghost" href={offer.url} target="_blank" rel="noreferrer noopener">
          OFFICIAL PAGE ↗
        </a>
        <span className={`tag ${offer.source === "research" ? "tag-mint" : ""}`}>
          {offer.source === "research" ? "found by research" : "catalog"}
        </span>
      </footer>
    </article>
  );
}

/**
 * Legitimate free-access offers. CadoBoard never collects, scrapes or reuses
 * credentials: links open official provider pages for the operator to sign up
 * themselves, and keys stay in .env on their own PC.
 */
export function OffersModal({
  snap,
  onResearch,
  onClose,
}: {
  snap: Snapshot;
  onResearch: () => void;
  onClose: () => void;
}) {
  const { offers } = snap.offers;
  const configured = offers.filter((offer) => offer.configured).length;

  return (
    <Modal
      eyebrow="FREE ACCESS · LEGITIMATE SOURCES ONLY"
      title="Free-tier offers for PC components"
      subtitle="A component has access when it is routed to a provider you hold a key for, or to a keyless free model. Every component on a PC needs access for that PC to power on."
      onClose={onClose}
      size="lg"
    >
      <div className="offers-top">
        <div className="offers-count">
          <span className="eyebrow">RAILS CONFIGURED HERE</span>
          <b>
            {configured}/{offers.length}
          </b>
        </div>
        <div className="offers-policy">
          <b>How this works:</b> scan public provider pages only. No leaked or shared keys, no
          automated signups, no credential scraping. Sign up yourself, put your own key in{" "}
          <code>.env</code> on the PC that uses it, restart, then route components to it.
        </div>
        <button
          type="button"
          className="btn primary"
          onClick={onResearch}
          disabled={snap.offers.researching || snap.dryMode}
          title={snap.dryMode ? "Live web research needs a Kado key (dry mode)" : "Ask the NIC to scan public provider pages for current free tiers"}
        >
          {snap.offers.researching ? "RESEARCHING…" : "SCAN PUBLIC FREE TIERS"}
        </button>
      </div>

      {snap.offers.researchError && <div className="goal-error">{snap.offers.researchError}</div>}
      {snap.offers.lastResearchAt && (
        <div className="offers-stamp">
          last public scan {new Date(snap.offers.lastResearchAt).toLocaleString()}
        </div>
      )}

      <div className="offers-grid">
        {offers.map((offer) => (
          <OfferCard key={offer.id} offer={offer} />
        ))}
      </div>
    </Modal>
  );
}

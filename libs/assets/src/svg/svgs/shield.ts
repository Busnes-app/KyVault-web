import { KROTRI_BUILD, svg } from "../svg";

const BitwardenShield = KROTRI_BUILD
  ? svg`
<svg version="1.1" viewBox="0 0 56 56" xmlns="http://www.w3.org/2000/svg" fill="none" role="img" aria-label="Krotri Vault">
  <title>Krotri Vault</title>
  <rect x="2" y="2" width="52" height="52" rx="14" fill="var(--accent, #5b4482)"/>
  <circle cx="28" cy="28" r="16" fill="none" stroke="var(--button-text, #ffffff)" stroke-width="3.2"/>
  <circle cx="28" cy="25" r="4.5" fill="var(--button-text, #ffffff)"/>
  <path d="M25.5 28.5h5l1.4 9.5h-7.8l1.4-9.5z" fill="var(--button-text, #ffffff)"/>
</svg>
`
  : svg`
<svg version="1.1" viewBox="0 0 56 56" xmlns="http://www.w3.org/2000/svg" fill="none" role="img" aria-label="KyVault">
  <title>KyVault</title>
  <rect x="2" y="2" width="52" height="52" rx="14" fill="var(--accent, #bf3f18)"/>
  <circle cx="28" cy="28" r="16" fill="none" stroke="var(--button-text, #ffffff)" stroke-width="3.2"/>
  <circle cx="28" cy="25" r="4.5" fill="var(--button-text, #ffffff)"/>
  <path d="M25.5 28.5h5l1.4 9.5h-7.8l1.4-9.5z" fill="var(--button-text, #ffffff)"/>
</svg>
`;

export { BitwardenShield };

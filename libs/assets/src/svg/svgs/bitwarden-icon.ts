import { KROTRI_BUILD, svg } from "../svg";

export const BitwardenIcon = KROTRI_BUILD
  ? svg`
<svg width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Krotri Vault">
  <title>Krotri Vault</title>
  <rect width="20" height="20" rx="5" fill="var(--accent, #5b4482)"/>
  <circle cx="10" cy="10" r="5.6" fill="none" stroke="var(--button-text, #ffffff)" stroke-width="1.5"/>
  <circle cx="10" cy="8.9" r="1.6" fill="var(--button-text, #ffffff)"/>
  <path d="M9.1 10.2h1.8l.5 3.3H8.6l.5-3.3z" fill="var(--button-text, #ffffff)"/>
</svg>
`
  : svg`
<svg width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="KyVault">
  <title>KyVault</title>
  <rect width="20" height="20" rx="5" fill="var(--accent, #bf3f18)"/>
  <circle cx="10" cy="10" r="5.6" fill="none" stroke="var(--button-text, #ffffff)" stroke-width="1.5"/>
  <circle cx="10" cy="8.9" r="1.6" fill="var(--button-text, #ffffff)"/>
  <path d="M9.1 10.2h1.8l.5 3.3H8.6l.5-3.3z" fill="var(--button-text, #ffffff)"/>
</svg>
`;

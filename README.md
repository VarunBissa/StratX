# StratX - Professional Stock Option Strategy Analyzer

An institutional-grade, full-width responsive Stock Option Strategy Analyzer built with HTML5, CSS3, JavaScript, and Node.js, featuring real-time market data integration with **Angel One SmartAPI** and an interactive **Google Gemini AI Copilot** capable of executing strategy actions directly on the dashboard.

---

## Key Features

1. **Multi-Leg Option Strategy Builder & Payoff Simulator**:
   - Pre-built strategy templates: Bull Call/Put Spreads, Bear Call/Put Spreads, Long/Short Straddles, Strangles, Iron Condors, Iron Butterflies, Ratio Spreads, etc.
   - Interactive high-DPI Canvas payoff visualizer with both **At Expiry** and **Target Date (T+N)** payoff curves.
   - Target Date and Implied Volatility (IV) shift sliders with real-time recalculation.
   - Live Breakeven calculation, Max Profit, Max Loss, Risk-to-Reward ratio, and Probability of Profit (POP).

2. **Accurate Quantitative Greeks Engine (Black-Scholes)**:
   - Real-time Delta ($\Delta$), Gamma ($\Gamma$), Theta ($\Theta$ decay per day), Vega ($\nu$), and Rho ($\rho$).
   - Portfolio Scenario Simulation Matrix evaluating price moves (-5% to +5%) and time elapsed.

3. **Live Option Chain & Market Depth**:
   - Supports **NIFTY 50**, **BANKNIFTY**, **FINNIFTY**, **MIDCPNIFTY**, **SENSEX**, and top F&O stocks (**RELIANCE**, **HDFCBANK**, **TCS**, **INFY**, **ICICIBANK**, etc.).
   - Full strike ladder with ATM marker, Put-Call Ratio (PCR), and Max Pain Strike computation.
   - Visual Open Interest (OI) bars and OI Change indicators.
   - One-click **BUY** and **SELL** buttons to instantly add legs to your active strategy workspace.

4. **AlphaQuant AI Copilot (Powered by Google Gemini Free Tier)**:
   - Embedded quantitative AI assistant powered by Google Gemini API free-tier models (`gemini-2.5-flash`, `gemini-2.0-flash`, `gemini-1.5-flash`).
   - **Direct UI Action Execution (Agentic Tool Calling)**: The AI can directly execute tasks on the web app:
     - *"Build an Iron Condor on Nifty"* &rarr; automatically updates legs and curves.
     - *"Create a Bull Call Spread on BankNifty"* &rarr; switches underlying and loads spread.
     - *"Analyze the Greeks and risk of my current position"* &rarr; inspects active portfolio metrics.
     - *"Clear all legs"* &rarr; resets workspace.
   - Built-in offline fallback: Works even before you paste your API key!

5. **Angel One SmartAPI Integration**:
   - Secure server-side authentication using Client Code, PIN, SmartAPI Key, and automated TOTP generation via `speakeasy`.
   - Seamless fallback: High-fidelity realistic market simulation active when keys are pending, allowing immediate zero-friction testing.

6. **Institutional Terminal Design**:
   - Full-bleed edge-to-edge justified layout covering 100% of the screen width without center-clumping.
   - Fully responsive across Mobile devices, Tablets, Laptops, and Ultra-wide PC monitors.
   - Zero AI slop: High contrast, dark obsidian aesthetic with tabular monospace numbers.

---

## Security & Git Safety

- All sensitive keys (Angel One API key, Client Code, PIN, TOTP Secret, Gemini API Key) are stored exclusively in `.env`.
- `.env` is registered in `.gitignore` and **never committed or pushed to any repository**.
- Code is kept strictly on your local system until you instruct to push to git.

---

## Configuration

Edit your local `.env` file to add your API credentials:

```ini
PORT=3000

# Google Gemini API Key (Free tier from https://aistudio.google.com/)
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-2.5-flash

# Angel One SmartAPI Credentials (https://smartapi.angelbroking.com/)
ANGEL_API_KEY=your_angel_api_key_here
ANGEL_CLIENT_CODE=your_client_code
ANGEL_PIN=your_4_digit_pin
ANGEL_TOTP_SECRET=your_totp_secret_key

# Market data mode: 'auto' connects to Angel One if keys exist, else runs live simulation
MARKET_DATA_MODE=auto
```

You can also update and test keys dynamically anytime inside the web app via the **Settings** icon on the top header.

---

## Running the Application

To start the server:
```bash
npm start
```

Or for automatic reload during development:
```bash
npm run dev
```

Open your browser at:
```
http://localhost:3000
```

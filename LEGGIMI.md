# GrokBot Solana — guida passo passo

Bot di trading **completamente automatico** su Solana. Gira sul **tuo computer**, lo controlli dal PC o dall'**iPhone**, usa **Phantom** per depositare e prelevare e **Jupiter** per gli scambi. Non servono API a pagamento.

> ⚠️ **Leggi prima di usare soldi veri.** Il trading automatico, soprattutto sulle meme coin, può far perdere velocemente il capitale. Nessuna strategia garantisce profitti. Parti in **SIMULAZIONE**, poi prova la modalità reale con un importo piccolo che puoi permetterti di perdere.

---

## 1. Cosa ti serve

- Un computer Windows, Mac o Linux che resti **acceso** mentre il bot lavora (se il PC si spegne o va in stop, il bot si ferma).
- **Node.js** (gratuito): scarica la versione **LTS** da <https://nodejs.org/it/download> e installala con le opzioni predefinite.
- **Phantom**: estensione per il browser del PC (<https://phantom.com/download>) e/o app su iPhone.

## 2. Avvio

1. Estrai lo zip in una cartella, per esempio `Documenti/GrokBot`.
2. Avvia:
   - **Windows**: doppio clic su `avvia-windows.bat`.
   - **Mac**: doppio clic su `avvia-mac.command` (la prima volta: clic destro → *Apri* → *Apri*).
   - **Linux**: `./avvia-mac-linux.sh` dal terminale.
   - In alternativa, da terminale nella cartella: `npm install` e poi `npm start`.
3. La prima volta installa i componenti (1–2 minuti). Poi si apre il browser su **http://localhost:8787**.
4. **Lascia aperta la finestra nera**: se la chiudi il bot si ferma.

## 3. Primo accesso

1. Scegli un **PIN** di 6–12 cifre. Serve per entrare dall'iPhone e da altri dispositivi. (Il primo PIN si può impostare solo dal computer dove gira il bot.)
2. Nella schermata **Capitale di partenza** scegli:
   - **Modalità**: *Simulazione* (consigliato all'inizio) o *Reale*.
   - **Valuta**: USDC (consigliato: i profitti e il kill switch restano in dollari) oppure SOL.
   - **Budget massimo**: il bot non userà mai più di questa cifra.
3. Premi **Avvia sessione** e poi **Avvia** nella barra in basso.

## 4. La schermata principale

- **Saldo in €** con profitto/perdita e moltiplicatore (es. `1,02x`), grafico dell'andamento.
- **Sala operativa**: gli 8 bot si muovono davvero quando il motore lavora (scansione, filtro, analisi, swap su Jupiter, monete che entrano/escono dalla cassa). **Tocca un bot** per leggere cosa sta decidendo e perché.
- **Token analizzati / scartati / approvati**, **Banco · 8 agenti** (tocca una riga per lo storico), **Logger** in tempo reale, **Scartati per regola**, posizioni aperte, storico e portafogli.

### Gli 8 agenti
| Agente | Ruolo |
|---|---|
| SCANSIONE (Scout) | trova token: lista principale (SOL, JUP, BONK, WIF, JTO, PYTH, RAY, POPCAT) + meme Solana nuovi/di tendenza da DexScreener |
| VERIFICA (Filtro) | regole anti-rug: liquidità, volume, età del pool, market cap, pump/crollo, vendite>acquisti, mint/freeze authority, RugCheck, holder concentrati |
| SOCIAL (Flusso) | flusso reale acquisti/vendite e accelerazione dei volumi (DexScreener) |
| CAPO (Analista) | indicatori su candele 1 minuto reali: EMA 9/21, trend 5m, RSI, momentum, volatilità (ATR); sceglie il migliore |
| DIMENSIONE | quanto investire (max % del capitale, metà per i meme, ridotto se volatile) |
| RISCHIO | stop-loss/target in base alla volatilità, trailing stop, limiti giornalieri, posizioni max, **kill switch** |
| ESECUZIONE | quote e swap su Jupiter (gratuito), firma con il wallet del bot, conferma on-chain |
| SORVEGLIANZA | controlla le posizioni e chiude a target, stop, trailing o tempo massimo |

### La sala operativa: 12 analisti → 2 trader
Niente più galassia né pianeti: un'app di trading con **12 analisti** che studiano il mercato e **2 trader** che sono gli **unici** ad aprire operazioni.
- **I 12 analisti** (non operano, votano LONG, SHORT o si astengono, con una fiducia 0–100%): 📈 Trend (EMA 9/21 su 1 e 5 min), 🚀 Momentum (15/60 min), 💥 Breakout (Donchian 20 su 5 min), 🔄 Contropiede (RSI/Bollinger), 🌊 Flusso ordini (acquisti/vendite, accelerazione del volume), 🐸 Cacciatore meme (solo spot), 📰 Notizie (sentiment RSS, solo SOL/BTC/ETH), ⚖️ Funding & L/S (funding e long/short ratio, solo SOL/BTC/ETH), ⚡ Volatilità (squeeze/ATR), 🧭 Multi-timeframe, 🐋 Balene & liquidità, 🌍 Macro BTC (BTC, capitalizzazione totale, Fear&Greed). Le strategie promosse dal backtest del Mentore rinforzano o indeboliscono i loro voti.
- **I 2 trader**: **Alpha** (aggressivo, momentum e leva: long e short 5x/10x su SOL, BTC, ETH con Jupiter Perps; entra con consenso ≥ 28% e almeno 3 analisti d'accordo) e **Omega** (selettivo, spot 1x solo long su tutte le altre cripto di Solana, memecoin comprese, dopo i controlli anti-truffa; consenso ≥ 36% e almeno 4 analisti d'accordo). Ognuno dà più peso agli analisti del suo stile.
- **Consenso pesato**: (peso dei voti a favore × fiducia − peso dei voti contro × fiducia) ÷ (peso di chi ha votato + 30% del peso di chi si astiene). I pesi li aggiorna il **Mentore** a ogni trade chiuso: chi aveva ragione pesa di più (fino a 1,6), chi sbagliava di meno (fino a 0,4).
- **Tante posizioni in poco tempo**: scansione ogni **10 s**, radar con SOL/BTC/ETH + fino a **12 cripto spot**, fino a **4 ingressi per giro** (3 per trader), fino a **8 posizioni** insieme (regolabile fino a 15). Una posizione per cripto; sui perps mai long e short insieme sullo stesso asset.
- **Dimensione**: margine = capitale × «margine massimo per operazione» (default e tetto rigido **20%**) × forza del consenso (dal 40% al 100%). Esempio: consenso 30% → 70% di 20% = 14% del capitale. Il contante disponibile limita comunque: con 20% pieno ci stanno 5 posizioni, con consensi più bassi (dimensioni più piccole) ne entrano di più.
- **Correzioni del Mentore**: dopo 2 perdite di fila un trader chiede un consenso più alto (+5 punti, max +15); dopo 3 si ferma 2 minuti. Il Mentore resta com'era: notizie ogni 90 s, post-mortem, backtest delle strategie.
- **Schede in basso**: **Home** (capitale con grafico, PnL oggi/totale, ROI, misuratori di rischio, i 2 trader, posizioni, segnali in tempo reale, Mentore e notizie) · **Trader** (PnL, vincenti, posizioni, ultima decisione con gli analisti a favore/contro, pausa del trader) · **Analisti** (griglia dei 12 con segnale attuale, fiducia, % di successo e peso; flusso dei segnali; diario, conoscenze, strategie e logger del Mentore) · **Posizioni** (ingresso, prezzo attuale, stop, target, PnL, «Chiudi») · **Wallet** · **Impostazioni** (cursori del rischio, impostazioni avanzate, sicurezza).
- **🐸 Memecoin: filtri allentati** (acceso): liquidità ≥ 50k $, volume 24h ≥ 100k $, capitalizzazione ≥ 1M $, età ≥ 24 ore, top holder ≤ 60%, volume organico ≥ 20. Anti-truffa sempre attivi: via di vendita su Jupiter (anti-honeypot), niente autorità di mint/freeze, RugCheck senza rischi gravi, Token-2022 rischiosi scartati, niente pump/crolli estremi. Solo spot 1x long.
- **Spot REALE**: in REALE gli acquisti spot veri (Omega) partono solo se accendi «Spot REALE» in Impostazioni. Leva e short reali (Alpha) restano bloccati fino al test con 5-10 USDC.
- **Wallet**: saldo del bot, SOL e prezzo, ROI, **Deposita** (firmi in Phantom) e **Preleva** (in REALE con la password del wallet del bot, fondi solo al tuo Phantom), **Phantom**, **Budget**, **Wallet bot** (crea, sblocca/blocca, esporta chiave, backup cifrato, indirizzo di prelievo), **Guida REALE**, indirizzo pubblico con **QR** e **Copia**, saldi e transazioni reali. Tutto invariato.
- **Dati vecchi**: posizioni aperte e storico dell'Osservatorio passano automaticamente ai trader (perps → Alpha, spot → Omega; il vecchio bot resta salvato come `origBot`). Niente si perde.

## 5. I pulsanti

- **Phantom**: collega il tuo wallet.
- **Budget**: cambia capitale e modalità.
- **Deposita**: sposta il budget da Phantom al wallet del bot (lo confermi tu in Phantom).
- **Avvia / Pausa** (in alto a destra): fa lavorare la sala (12 analisti, Alpha e Omega) / la ferma (le posizioni aperte restano protette da stop e target). Dopo ogni aggiornamento il bot riparte in pausa: premi **Avvia**.
- **Preleva**: vende tutto e rimanda tutti i fondi al tuo Phantom.
- **Impostazioni**: rischio, token, RPC, wallet del bot, accesso da iPhone, stop di emergenza.

## 6. Passare ai soldi veri (modalità REALE)

Phantom non permette a un'app di firmare da sola ogni operazione, quindi il bot usa un **wallet dedicato** (separato dal tuo Phantom) che contiene solo il budget che gli dai.

1. **Impostazioni → Guida trading reale** (oppure scegli *Reale* nella schermata Budget).
2. **Crea il wallet del bot** con una password (almeno 8 caratteri). La chiave è cifrata su questo PC (scrypt + AES-256-GCM) e non viene mai inviata da nessuna parte. **Se perdi la password non si recupera.**
3. **Collega Phantom**.
4. **Deposita**: il pulsante prepara un trasferimento del budget + **0,03 SOL** di riserva per le commissioni. Controlla importo e destinatario in Phantom e conferma. Il primo indirizzo Phantom che deposita diventa l'**indirizzo di prelievo**.
5. Scrivi **ATTIVA REALE** e conferma. Poi premi **Avvia**.

Ogni transazione reale è nel Logger e in *Portafogli* con il link a **Solscan**.

**Preleva tutto** (serve la password del wallet): ferma il bot, vende tutte le posizioni, invia tutti gli USDC e i SOL al tuo Phantom, chiude i conti token vuoti per recuperare l'affitto.

**Dopo un riavvio del PC** il wallet del bot è bloccato e il trading è in pausa: entra nell'app, sbloccalo con la password e premi Avvia. (Per un avvio automatico senza intervento esistono le variabili `BOT_WALLET_PASSWORD` e `BOT_AUTOSTART=1`, ma mettere la password in chiaro in un file riduce la sicurezza: usale solo se sai cosa fai.)

## 7. Usarlo dall'iPhone

**Stessa rete Wi-Fi di casa**
1. Nella finestra nera c'è l'indirizzo *Da iPhone* (es. `http://192.168.1.20:8787`) e un **QR code**: inquadralo con la fotocamera. Lo trovi anche in **Impostazioni → Apri da iPhone**.
2. Entra con il PIN.
3. In Safari: **Condividi → Aggiungi alla schermata Home**. Si apre a schermo intero come un'app.
4. Se Windows chiede di consentire l'accesso alla rete per Node.js, scegli **Reti private → Consenti**.

**Phantom su iPhone (deposito dal telefono)**
Su iPhone il collegamento a Phantom funziona dentro l'app Phantom: tocca **Phantom** nell'app → **Apri in Phantom**. La pagina si apre nel browser interno di Phantom, dove colleghi il wallet e firmi il deposito (dovrai inserire di nuovo il PIN). Se Phantom non apre un indirizzo `http://`, usa l'accesso HTTPS qui sotto (Tailscale Serve o Cloudflare).

**Fuori casa (gratis)**
- **Tailscale (consigliato, privato)**: crea un account gratuito su <https://tailscale.com>, installa Tailscale sul PC e sull'iPhone con lo stesso account. Poi dall'iPhone apri `http://NOME-DEL-PC:8787` (o l'IP 100.x.x.x mostrato da Tailscale). Per avere HTTPS: sul PC esegui `tailscale serve --bg 8787` e usa l'indirizzo `https://…ts.net` che ti mostra.
- **Cloudflare Quick Tunnel (senza account)**: installa `cloudflared` (<https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/>) e lancia `cloudflared tunnel --url http://localhost:8787`. Ti dà un indirizzo `https://….trycloudflare.com` che cambia a ogni avvio. È pubblico: ti protegge solo il PIN, quindi scegline uno lungo e chiudi il tunnel quando non serve.

## 8. Tenere il bot acceso 24/7

- **Windows**: Impostazioni → Sistema → Alimentazione → *Sospensione: Mai* (con alimentatore collegato).
- **Mac**: il file di avvio usa `caffeinate`, che impedisce lo stop finché il bot è aperto. Lascia il Mac collegato alla corrente e non chiudere il coperchio (salvo con monitor esterno).
- Connessione Internet stabile. Se manca la rete, il bot non apre nuove operazioni (indicatore "DATI IN ATTESA") e riprova da solo.

## 9. Impostazioni di rischio (valori iniziali)

| Impostazione | Valore | Significato |
|---|---|---|
| Kill switch % | 20 | se il capitale scende del 20%, vende tutto (in USDC) e si ferma |
| Kill switch assoluto | 0 (off) | come sopra ma in importo fisso |
| Limite di perdita giornaliera | 15% | niente nuovi ingressi fino a domani (le posizioni aperte restano protette) |
| Esposizione totale max | 400% | somma di margine × leva di tutte le posizioni; oltre, il trade viene ridotto o bloccato |
| Scansione | ogni 10 s | |
| Cripto | SOL, BTC, ETH con leva + fino a 12 spot | Alpha: leva 5x/10x long e short su Jupiter Perps · Omega: spot 1x solo long |
| Margine massimo per operazione | 20% (1–20) | del capitale, scalato dalla forza del consenso (40–100%); tetto rigido 20% |
| Posizioni max | 8 (1–15) | |
| Slippage | 100 bps (1%) | |
| Impatto prezzo max | 1% | se lo swap muove troppo il prezzo, non entra |
| Durata max | 240 min | poi chiude comunque |
| Filtri meme | Liq ≥ 40k $, Vol 24h ≥ 3k $, età dalla creazione del pool ≥ 1 minuto, MCap ≥ 300k $, RugCheck ≤ 30, niente mint/freeze authority | |

Leva e short solo su **SOL, BTC, ETH** tramite Jupiter Perps (Alpha), leva **5x o 10x** (minimo 5x, default 5x, limite rigido 10x); sulle altre cripto spot 1x solo long (Omega).

**Rischio per operazione (onesto)**: con margine 20% e leva 5x l'esposizione è il 100% del capitale; lo stop resta entro il 40% della distanza dalla liquidazione (a 5x al massimo ~7,9%, in pratica lo stop ATR, max 6%), quindi una singola operazione può perdere circa 1–2% del capitale con uno stop tipico del 1–2%, fino a ~6% nel caso peggiore. Prima (margine 7%) era circa un terzo. Più posizioni aperte = rischi che si sommano: per questo ci sono l'esposizione massima (400%), il limite giornaliero (−15%) e il kill switch (−20%).

### Uscite furbe (attive di default)
R = distanza dello stop-loss iniziale, calcolata sulla volatilità (ATR × 2,2, tra 1,5% e 10%; meme almeno 3%).
- **Presa parziale 1**: a +1R vende il 40% e sposta lo stop a pareggio (+0,3% per coprire le commissioni).
- **Presa parziale 2**: a +2R vende un altro 30% della quantità iniziale.
- **Trailing stop**: si attiva da +1R e segue il massimo a 1,5 × ATR di distanza, mai più largo dello stop iniziale; non scende mai.
- **Meme**: prese e trailing più vicini (× 0,75).
- **Uscita a tempo**: dopo 90 minuti sotto +0,5% e senza prese, chiude. Resta il limite massimo di 240 minuti.
- **Uscita rapida**: crollo oltre il 3% (o 2 × ATR) in 5 minuti sotto la EMA9, oppure sui meme vendite ≥ 75% delle transazioni dell'ultima ora (almeno 40), dopo i primi 3 minuti.
Le prese parziali entrano subito nel PnL realizzato; il resto resta "aperto". Nello storico il trade compare una sola volta, alla chiusura completa, con il rendimento complessivo (ed è da questo che impara il Mentore). Tutto è modificabile in Impostazioni → Uscite furbe.

### LONG + SHORT (Jupiter Perps, leva 5x / 10x)
- Il CAPO cerca anche segnali **SHORT** speculari a quelli LONG: EMA9 sotto EMA21, trend 5m ribassista, EMA21 in discesa, RSI 28–50, momentum 15m negativo, flusso non in acquisto; niente short se il mercato SOL sale più dell'1% in un'ora.
- Solo **SOL, BTC, ETH** si possono shortare (mercati Jupiter Perps, collaterale **USDC**). Mai un long e uno short sullo stesso asset insieme.
- **Margine** = fino al 20% del capitale × forza del consenso (non cambia con la leva). **Leva** selezionabile 5x (default e minimo) o 10x → con margine 20% esposizione 100% o 200% del capitale. Valori sotto 5x vengono portati a 5x.
- **Long con leva** (acceso di default, migrazione v7): i LONG su SOL/BTC/ETH usano Jupiter Perps alla stessa leva. Se lo spegni il bot fa solo SHORT. Gli altri token non vengono più comprati; una posizione spot già aperta resta gestita (stop, prese, trailing) fino alla chiusura, senza vendite forzate.

| Leva | Liquidazione (movimento contrario) | Stop-loss massimo | Chiusura forzata |
|---|---|---|---|
| 5x | ~19,7% | 7,9% (in pratica lo stop ATR, max 6%) | 15,7% |
| 10x | ~9,7% | 3,9% | 7,7% |

Prese parziali e trailing sono multipli dello stop, quindi con più leva diventano automaticamente più stretti.
- **Commissioni** (lette on-chain il 25/11/2026): 0,06% all'apertura + 0,06% alla chiusura sull'esposizione, più il **prestito orario** (oggi ~0,0001%/h; in simulazione contiamo 0,001%/h, prudente). L'impatto prezzo per importi piccoli è trascurabile.
- **Liquidazione**: lo stop-loss è sempre al massimo il 40% della distanza dalla liquidazione (commissioni e prestito inclusi) e il bot chiude comunque se il prezzo arriva all'80% della distanza.
- Uscite furbe specchiate: prese parziali quando il prezzo scende, stop a pareggio, trailing che scende col minimo, uscita rapida su rimbalzo, time stop.
- **Stato in REALE**: le transazioni (apertura, chiusura parziale e totale) sono costruite dal bot e **simulate su mainnet** con esito positivo (`node scripts/perps-check.js`, nessun invio). L'esecuzione da parte dei keeper Jupiter con fondi veri non è ancora verificata, quindi **in REALE il bot non apre nessuna nuova operazione**: dashboard e Logger mostrano *«In REALE nessuna nuova operazione: la leva è ancora in attesa del test con 5-10 USDC.»* Le posizioni già aperte continuano a essere gestite. In SIMULAZIONE funzionano completamente.

### Il Mentore (9° bot)
Impara da ogni trade chiuso, simulato o reale (i reali pesano 1,5×), quali caratteristiche portano a vincere o perdere: tipo di token, età del pool, volume, liquidità, fascia oraria, volatilità, RSI, momentum, flusso acquisti/vendite, condizioni rispettate e andamento di SOL. Le statistiche sono smussate (prior bayesiano di 8 trade verso la media), salvate in `knowledge.json` e sopravvivono ai riavvii. Dopo 10 trade inizia a consigliare: riordina i candidati e la watchlist e blocca i setup con rendimento atteso negativo e un pattern chiaramente perdente (≥ 8 trade, < 40% vincenti). Non cambia mai il 7% per operazione, i filtri minimi, lo stop-loss o il kill switch.

### Strategie studiate dal Mentore (ricerca sul web)
Il MENTORE legge ogni 15 minuti dati gratuiti dal web (nessuna chiave, nessuna API a pagamento): candele di SOL/BTC/ETH (Binance, con riserva Bybit → OKX → Coinbase → Kraken se una borsa blocca il server), funding e open interest dei perpetui (Binance/Bybit/OKX) e l'indice Fear & Greed (alternative.me).
Ogni 2 ore studia 12 strategie molto usate — trend following EMA+ADX, breakout Donchian, mean reversion RSI+Bollinger, momentum MACD, VWAP, volatility squeeze, funding contrarian, regime Fear & Greed, Supertrend, pullback RSI(2), momentum ROC 24h, contrarian long/short OKX — con un backtest **walk-forward** su 10–60 giorni di candele 5m/15m/1h, alla tua leva, con commissioni Jupiter (0,06% + 0,06%), slittamento, prestito, margine 7% e stop sempre prima della liquidazione.
I parametri si scelgono sul passato e il voto si dà su settimane mai viste (fuori campione). Una strategia diventa **attiva** solo se resta positiva dopo lo "sconto" per pochi dati (≥ 8 operazioni, profit factor > 1,1, drawdown < 25%); in un regime di mercato dove perde viene ignorata. Le attive danno un voto al CAPO (possono far entrare o bloccare un ingresso), ma non cambiano mai margine, leva, stop o kill switch. Le vedi nella scheda "Strategie studiate dal Mentore"; lo stato pubblico delle fonti è su `/api/research/status`. I risultati passati non garantiscono quelli futuri.

### Diario del Mentore: post-mortem e correzioni automatiche
Ogni trade chiuso (simulato o reale) riceve un **post-mortem**: subito una prima diagnosi, poi la verifica finale 60 minuti dopo l'uscita guardando dove è andato il prezzo. Errori riconosciuti: entrata contro il trend, stop troppo stretto o troppo largo, uscita troppo presto, entrata senza slancio, commissioni più grandi del movimento, funding/posizionamento avverso, volatilità troppo alta, notizie ad alto rischio.
Dal post-mortem il Mentore fa **correzioni piccole e limitate** per cripto e direzione (es. "SOL LONG"): stop ×0,8–1,3, target ×1–1,4, selettività degli ingressi 0–3, pause di 2–6 ore per i setup perdenti (es. niente LONG in mercato in ribasso), soglia del rischio notizie. Ogni correzione è graduale (5% alla volta) e dopo 6 trade viene giudicata: se i risultati sono peggiorati, viene **annullata** (rollback). Non cambia mai la leva (minimo 5x), il margine del 7%, lo stop prima della liquidazione, il kill switch, le chiavi o il PIN.
Ogni ~90 secondi legge anche le **notizie** da 6 feed RSS gratuiti (CoinDesk, Cointelegraph, Decrypt, The Block, CryptoSlate, Bitcoin Magazine), con richieste condizionali (se il feed non è cambiato il server risponde 304 senza dati), timeout di 8 s per feed e pausa crescente per un feed che dà errori o limita le richieste; solo i titoli nuovi vengono valutati: un conteggio di parole nei titoli dà sentiment e rischio per SOL/BTC/ETH; con rischio alto non apre nuove operazioni su quella cripto. Ogni ora legge il contesto (CoinGecko: mercato totale; DefiLlama: TVL di Solana ed Ethereum; OKX: rapporto long/short). Tutto è nella scheda "Diario del Mentore". Il sentiment è un indizio semplice, non una previsione.

## 9b. Ritmo e chiave resoconto

**Ritmo** (Impostazioni → Ritmo): quanto in fretta i trader entrano. Stop, tetto 20% per operazione, limite di perdita giornaliera, kill switch, controlli anti-truffa e blocchi REALE sono identici in tutti e tre.

| Ritmo | Giro | Ingressi per giro (per trader) | Soglie Alpha / Omega | Pausa sulla stessa cripto | Radar spot |
|---|---|---|---|---|---|
| Prudente | 15 s | 3 (2) | 26%·3 / 34%·3 | 10 min | 12 |
| Normale | 10 s | 4 (3) | 22%·2 / 30%·3 | 5 min | 16 |
| Aggressivo (predefinito) | 5 s | 6 (4) | 18%·2 / 25%·2 | 2 min | 24, a rotazione |

In Aggressivo le pause del Mentore dopo le perdite durano la metà e un trader in pausa dopo 3 perdite riparte dopo 1 minuto. Più operazioni non vuol dire più guadagni.

**Chiave resoconto** (Impostazioni → Chiave resoconto → «Genera chiave resoconto»): un token `sbr_…` mostrato una sola volta; sul server resta solo un'impronta HMAC cifrata. Serve solo a leggere `GET /api/report` con l'header `Authorization: Bearer sbr_…` (30 letture ogni 10 minuti; 10 chiavi sbagliate bloccano quell'IP per 10 minuti). Non può comprare, vendere, prelevare o cambiare impostazioni e non contiene wallet né chiavi. «Revoca» la disattiva subito; generarne una nuova sostituisce la vecchia.

## 9e. TREND 2–4H: strategia di Alpha e Omega (dalla cache v31)

**Scelta di Samuele, consapevole del rischio.** Il vecchio consenso a 1 minuto era in perdita (profit factor 0,05 nei 21 trade reali; −86% nel backtest). TREND 4H rendeva meglio ma faceva solo 3–4 trade al mese. Su 1h e 15m nessuna delle 432 varianti testate guadagnava dopo i costi. Questa via di mezzo usa candele a 4 ore anche sulle cripto CORE di Solana, per avere più operazioni.

**Regole** (identiche nella ricerca `tools/trend-research/`):
- **Alpha** (perps SOL, BTC, ETH, long e short):
  - entra quando la EMA 20 incrocia la EMA 100 a 4 ore, nel verso della EMA 200;
  - stop a 4 × ATR, sempre entro il 40% della distanza di liquidazione;
  - trailing a 8 × ATR dopo +1R.
- **Omega** (spot solo long su JUP, RAY, JTO, PYTH, RENDER, W, ORCA, KMNO):
  - entra quando la EMA 10 incrocia sopra la EMA 30 a 4 ore e il prezzo è sopra la EMA 200;
  - stop a 1,5 × ATR, trailing a 8 × ATR dopo +1R;
  - anti-truffa e controllo della via di vendita su Jupiter sempre attivi.
- Ingresso solo entro la candela a 4 ore successiva al segnale. Nessun target fisso, nessuno stop a tempo, durata massima 21 giorni.
- **Rischio per operazione**: allo stop perdi circa l'1% del capitale (regolabile da 0,5% a 3%). Il margine non supera mai il 20% del capitale; restano anche esposizione massima e contante.
- Gli analisti a 1 minuto continuano a votare, ma solo come informazione.
- Restano invariati kill switch, perdita giornaliera, REALE (perps reali bloccati, Spot REALE spento), PIN e wallet.
- Si spegne in Impostazioni → Strategia.

**Come sono stati scelti i parametri:** con la stessa regola di ogni passo del walk-forward, cioè il profit factor più alto sugli ultimi 12 mesi con almeno 2 trade al mese. Negli ultimi 12 mesi questi parametri hanno fatto circa 2,5 trade al mese su Alpha e 7,8 su Omega. Questi numeri sono in campione, quindi ottimistici.

**Risultato fuori campione del metodo** (walk-forward su 4 trimestri, commissioni e slittamento inclusi, rischio 1%):

| | Trade al mese | Vincenti | Profit factor | Rendimento | Drawdown max |
|---|---|---|---|---|---|
| Alpha perps | 3,0 | 46% | 1,30 | +5,1% | 9,6% |
| Omega spot | 10,6 | 37% | 1,10 | +5,7% | 18,3% |
| Insieme | 13,4 | 39% | 1,11 | +7,6% | 22,4% |

**Rischi:**
- 2 trimestri su 4 sono stati in perdita: −1,7% e −7,7%.
- Il vantaggio è piccolo: profit factor 1,11. Bastano costi un po' più alti per annullarlo.
- I costi spot su Jupiter sono stimati in 0,2% per lato.
- I parametri cambiano a seconda del periodo su cui si scelgono.
- Nessun guadagno è garantito.

## 9f. COPYTRADING (dalla cache v32): copia i trader migliori

Dalla v32 il bot **non usa più TREND 2–4H né la sala operativa a consenso** per aprire posizioni: copia gli acquisti spot dei trader che scegli tu dalla **Classifica trader**. TREND e analisti restano nel codice (spenti, `trendOn:false`) così una configurazione vecchia si carica senza errori. Lo storico SIM non viene cancellato.

**Fonti dati (gratuite, senza chiave)**
- **Pump.fun** – classifica PnL pubblica settimanale e mensile (`frontend-api-v3.pump.fun/pnl-leaderboard`). Fonte principale.
- **DexScreener** – liquidità ed età del token prima di ogni copia.
- **RPC Solana** – ultime transazioni dei trader seguiti, per riconoscere i loro acquisti e vendite.
- **Phantom** – non pubblica una classifica di trader: compare come fonte «non disponibile», nessun numero inventato. Deposito, prelievo e collegamento Phantom restano come prima.

**Filtri per entrare in classifica (regolabili in Impostazioni)**
- presente sia nella classifica mensile sia in quella settimanale (proxy onesto di «coerente su almeno 14 giorni»);
- almeno 12 posizioni nel mese, PnL **realizzato** mensile ≥ 1 SOL, rendimento ≥ 10%;
- al massimo 40 posizioni al giorno (oltre è probabilmente un bot);
- win rate minimo 45% **solo se calcolato da noi**: Pump.fun non lo pubblica, quindi compare «n/d».

**Regole di copia (default)**
- 5% del capitale per copia, mai oltre il 20% per operazione, massimo 25% del capitale sulle copie di un solo trader, massimo 8 trader seguiti;
- solo spot, 1x, solo long: niente leva sulle copie;
- token con liquidità ≥ 20.000 $, niente token nati da meno di 15 minuti (sniper), stessi controlli anti-truffa e anti-honeypot di prima;
- slippage massimo 1,5% (o il valore generale, se più basso), impatto prezzo massimo 3%;
- stop loss 20%, take profit 40%, uscita quando il trader vende lo stesso token;
- pausa di qualche minuto prima di ricomprare lo stesso token dallo stesso trader;
- se le nostre copie di un trader perdono il 30% del capitale, smettiamo di seguirlo in automatico;
- i wallet seguiti si controllano ogni 20 secondi; alla prima lettura si salva solo il punto di partenza (non si copiano trade vecchi).

**Sicurezza invariata**: SIMULAZIONE di default, Spot REALE spento finché non lo attivi, leva e short REALI bloccati, limite di perdita giornaliera, kill switch, PIN, wallet cifrato. Dopo ogni aggiornamento l'app riparte **in pausa**: premi «Avvia».

**Limiti onesti**: copiamo con qualche secondo di ritardo (controllo ogni 20 s + conferma), quindi prezzo d'ingresso e slippage sono peggiori di quelli del trader; i memecoin sono molto volatili; la classifica mostra il passato, non garantisce il futuro. **Nessun guadagno è garantito.**

### 9g. Copytrading migliorato (dalla cache v34)

**Statistiche calcolate da noi** (non copiate dalla classifica): per ogni trader della classifica e per quelli che segui leggiamo con calma, dal RPC Solana gratuito (publicnode, poi il tuo RPC, poi api.mainnet-beta), le sue ultime transazioni **firmate da lui** (quelle che citano soltanto il wallet non contano), ricostruiamo i trade chiusi e calcoliamo: win rate (con almeno 3 trade chiusi, sempre con il numero di trade), tenuta mediana, taglia mediana in SOL, % dell'utile che viene dal trade migliore (colpo fortunato), giorni in utile, % di acquisti nei primi 60 secondi di vita del token (sniper, età da DexScreener) e acquisti multipli nello stesso blocco (bundle), ore dall'ultimo swap. Cache di 3 ore, al massimo 3-4 wallet ogni 4 minuti. La finestra è quella recente (da poche ore a qualche giorno, secondo quanto è attivo il wallet) ed è scritta sulla scheda.

**Punteggio 0–100**: win rate 30, profit factor 25, utile non concentrato in un solo trade 20, giorni in utile 15, attività 10; penalità per sniper, bundle, inattività e perdita. La classifica è ordinata per punteggio, i primi 3 idonei sopra il minimo sono **Consigliati**.

**Filtri nuovi**: escluso chi è inattivo da più di 48 h (o non ha swap firmati), chi tiene i token meno di 1 minuto (mediana: bot, non copiabile), chi fa più del 60% dell'utile con un solo trade, chi compra spesso nei primi 60 s di vita del token (> 40%), chi ha win rate calcolato < 45% o è in perdita nella finestra.

**Cambio automatico (solo SIMULAZIONE, acceso di default)**: un trader seguito che peggiora (filtro non superato, punteggio molto basso, fuori classifica da 24 h) viene sostituito dal miglior consigliato non seguito. Mai prima di 6 ore da quando lo segui, mai con sue copie aperte, al massimo uno per giro; in REALE solo consigli. Si spegne in Impostazioni.

**Copie più veloci**: websocket `logsSubscribe` sul RPC pubblico (avviso immediato) + controllo ogni 10 s che legge solo le firme nuove dopo l'ultima vista (`until`). Le transazioni versione 1 sono lette correttamente (prima no: era il motivo per cui nessuna copia partiva). Non copiamo se il prezzo è già salito più del 15% sopra il prezzo pagato dal trader o se l'acquisto è più vecchio di 120 s.

**Uscite delle copie**: stop −20%; a +30% vendiamo il 50% e sul resto c'è un trailing stop del 15% dal massimo; target finale +150%; token fermo (6 h entro ±10%) → chiusura; quando il trader vende usciamo nella stessa proporzione (vende il 40% → vendiamo il 40%; ≥ 90% → tutto).

**Trader seguito ma escluso** dalle sue statistiche (sniper, bot velocissimo, colpo fortunato): i suoi acquisti non vengono copiati e la Home lo segnala con ⚠. **Perché non ha copiato**: in Home ogni acquisto di un trader seguito che non copiamo compare con il motivo.

**Prova locale**: `node tools/copy-replay/replay.js [wallet]` prende l'ultimo acquisto vero di un trader e lo fa passare per tutto il percorso in SIMULAZIONE (DexScreener, controlli anti-truffa, quote Jupiter reali, uscita proporzionale).

## 10. Limiti e rischi (onesti)

- **Nessun profitto garantito.** Le strategie con indicatori tecnici perdono spesso, soprattutto nei mercati laterali. Commissioni e slippage pesano sulle operazioni piccole. In simulazione le prime operazioni di prova sono state sia in guadagno sia in perdita.
- **Meme coin**: possono crollare in pochi minuti, anche dopo i filtri; lo stop-loss può scattare a un prezzo peggiore (slippage). Puoi disattivarle: Impostazioni → *Scansiona meme coin*.
- **Hot wallet**: la chiave del bot è sul tuo PC (cifrata). Se il PC è compromesso mentre il wallet è sbloccato, i fondi del bot sono a rischio. Tieni sul bot solo il budget e preleva quando hai finito.
- **Servizi gratuiti**: RPC pubblico di Solana, Jupiter, DexScreener, GeckoTerminal e RugCheck hanno limiti di richieste. Se sono lenti o fuori servizio il bot aspetta; per più affidabilità puoi inserire un tuo RPC (anche gratuito, es. Helius o QuickNode free) in Impostazioni → Rete.
- **Simulazione**: usa prezzi e quote **reali** di Jupiter (incluso l'impatto sul prezzo) e stima le commissioni di rete, ma nella realtà gli eseguiti possono differire.
- **PC acceso**: se il computer si spegne, le posizioni aperte restano nel wallet del bot senza protezione finché non lo riaccendi.

## 11. File e dati

- `data/` (creata al primo avvio): impostazioni, stato, storico, `wallet.enc.json` (chiave cifrata), `auth.json` (PIN cifrato). **Fai un backup di `wallet.enc.json`** se usi soldi veri. Non condividere mai questi file.
- Per ricominciare da zero: chiudi il bot e cancella la cartella `data/` (prima **preleva tutto**!).

## 11b. Sicurezza e protezione dei dati

- **Archivio cifrato**: tutti i file dati (`config`, `state`, `knowledge`, `mentor`, `matches`, `research`, `auth`) sono cifrati con **AES-256-GCM** e firmati con **HMAC-SHA256** (doppio controllo d'integrità; il nome del file è legato al contenuto). Scrittura atomica, permessi `0600`. I vecchi file in chiaro vengono cifrati da soli alla prima lettura.
- **Chiave dati**: 32 byte casuali in `data/.sb-datakey` (permessi `0600`, mai in git; chiavi di lavoro derivate con HKDF-SHA256). Facoltativa la variabile `DATA_ENC_KEY` in aggiunta: **se la imposti non toglierla più**. Se perdi `.sb-datakey` i dati del bot ripartono dai valori iniziali, ma **PIN (con `SETUP_PIN`) e wallet restano accessibili**.
- **PIN**: scrypt (N=2^17) + sale + "pepe" HMAC-SHA256, confronto a tempo costante; i vecchi hash vengono rifatti al primo accesso. 5 errori dallo stesso indirizzo → blocco 5 min (poi 10, 20… max 1 ora).
- **Sessioni**: cookie `HttpOnly; Secure; SameSite=Strict`, sul disco solo lo SHA-256 del token, scadenza 30 giorni (14 di inattività), rotazione ogni 12 ore, protezione CSRF su ogni comando.
- **Wallet**: scrypt (N=2^17) + AES-256-GCM con la tua password, **indipendente** dalla chiave dati: si apre sempre con la password o con il backup `WALLET_ENC_JSON`.
- **Rete**: intestazioni di sicurezza (CSP, HSTS, frame-ancestors, nosniff, Referrer-Policy, Permissions-Policy), limiti di richieste, validazione di tutti i parametri, solo HTTPS per le chiamate esterne, nessun segreto nei log o nelle risposte.
- **Test**: `node --test tests/security/` (accessi senza PIN su ogni rotta, forza bruta, sessioni, CSRF, intestazioni, path traversal, input malevoli, cifratura e manomissioni, fughe di segreti, TLS).

## 12. Per chi è tecnico

- `npm test` — test unitari (indicatori, filtri, rischio, uscite, cifratura, PIN, depositi, prelievo).
- `node scripts/sim-run.js 8` — motore in simulazione per 8 minuti su dati live.
- `node scripts/verify-real-path.js` — costruisce swap Jupiter e depositi reali e li fa **solo simulare** dall'RPC (non invia nulla).
- Variabili: `PORT` (8787), `HOST` (0.0.0.0), `DATA_DIR`, `NO_QR=1`, `OPEN_BROWSER=1`, `BOT_WALLET_PASSWORD`, `BOT_AUTOSTART=1`, `JUP_API`.

## Hosting cloud gratuito (sempre acceso, da iPhone)
Vedi **HOSTING-CLOUD.md**: Northflank Sandbox gratuito, HTTPS, volume persistente `/data`, Dockerfile incluso.


## 9h. «Cosa sta facendo adesso» (dalla cache v36)

In cima alla Home c'è una casella che spiega, in parole semplici e aggiornata ogni 2 secondi:

- **una frase grande** sullo stato attuale («Sono in pausa: premi Avvia per iniziare», «Sto osservando 4 trader, nessun acquisto nuovo negli ultimi 10 minuti», «Ho copiato gar0u: ho comprato … di $XYZ»);
- **ultimo controllo e prossimo controllo**, e se le fonti dati (RPC Solana, DexScreener, Pump.fun) rispondono;
- **una riga per ogni trader seguito**: ultima attività vista e cosa sta facendo il bot con lui;
- **gli ultimi 10 avvenimenti** con ora (Roma) e colore: acquisto/vendita visti, operazione che non è una compravendita, copia fatta, acquisto saltato con il motivo (liquidità bassa, token troppo nuovo, prezzo già salito, trader escluso…), presa di profitto, stop, uscita insieme al trader, trader sostituito, nessuna operazione nuova da 10 minuti.

Il diario tiene gli ultimi 200 avvenimenti, è salvato nello stato (resta dopo un riavvio) e compare anche in `/api/report` (`copy.activity`, ultimi 30).

## 9i. Token sulla curva Pump.fun e «copia gli stessi acquisti» (dalla cache v38)

I trader seguiti comprano quasi sempre token **ancora sulla curva di Pump.fun** (38 acquisti su 40 di gar0u il 30/11): DexScreener per questi token non dà la liquidità, quindi prima venivano tutti scartati («liquidità sconosciuta»).

- Il bot legge **la curva on-chain** (account `bonding-curve` del programma Pump.fun, RPC gratuito): **liquidità = SOL veri dentro la curva × prezzo SOL**, prezzo dalle riserve virtuali, età da DexScreener o dalla prima firma della curva. Token già **migrati** (PumpSwap, Raydium): DexScreener come prima.
- Curve **non standard** (per esempio quotate in PUMP invece che in SOL: 15 dei 40 acquisti di gar0u) e token appena migrati: la liquidità non si legge; **in SIMULAZIONE si copia lo stesso** al prezzo della quote Jupiter reale; in REALE no.
- **Richiesta di Samuele: copiare gli stessi acquisti dei trader, anche sui token appena nati.** Predefiniti (configurazione v20, modificabili in Impostazioni):
  - età minima del token **0 = filtro spento** (prima 15 minuti);
  - liquidità minima: curva Pump.fun **0 $**, pool **1.000 $** (prima 20.000 $);
  - sulle copie restano solo i controlli «non si può rivendere»: autorità mint/freeze attive, estensioni Token-2022 rischiose, **via di vendita su Jupiter**; punteggio RugCheck e «holder concentrati» non bloccano più le copie (sulla curva è la curva stessa a tenere quasi tutti i token);
  - impatto massimo delle copie **3%** come previsto: prima veniva letto per errore il valore generale degli spot (1%), più basso della sola commissione Pump.fun (~1,25%), e bloccava ogni copia sulla curva.
- Invariati: esclusione dei **trader** sniper (impostazione a parte), stop-loss, 5% per copia, tetto 20%, perdita giornaliera, kill switch, REALE (spot REALE spento), ritardo massimo e rincorsa del prezzo (15%).
- In SIMULAZIONE il prezzo d'acquisto viene dalle quote reali di Jupiter, che sulla curva includono la commissione Pump.fun e lo slittamento (verificato con il calcolo diretto sulla curva: scarto < 0,5%).
- Nel diario ogni token è indicato con simbolo **e indirizzo breve** (es. `$CTC (5345…pump)`): molti token Pump.fun hanno lo stesso simbolo.
- Analisi ripetibile: `node tools/copy-replay/curve-audit.js <wallet>`; prova completa su un acquisto vero: `node tools/copy-replay/replay.js <wallet>`.

## 9j. Copie più rapide (dalla cache v39-v40)

- **Websocket = via principale.** Appena un trader seguito firma una transazione, il websocket gratuito ci avvisa e controlliamo subito quel wallet. Ora c'è un battito ogni 20 s: se il server tace per 45 s ci riconnettiamo da soli (prima dopo 2 s, poi sempre più piano fino a 60 s) e ci re-iscriviamo a tutti i wallet. Usiamo `api.mainnet-beta.solana.com`: il websocket gratuito di publicnode non accetta `logsSubscribe`. Se il controllo periodico trova una transazione che il websocket non ha segnalato, quel wallet torna al controllo veloce per 15 min; dopo 3 buchi ci riconnettiamo.
- **Controllo di riserva ogni 3 s** (impostazione «Controllo nuovi swap», minimo 2 s, prima 10 s) solo per i wallet che il websocket in quel momento non copre; quelli coperti si ricontrollano ogni 15 s per sicurezza. Le chiamate sono distribuite (con 8 wallet non coperti: una ogni ~0,4 s) e leggono solo le firme nuove dopo l'ultima vista. Se l'RPC gratuito risponde 429 («troppe richieste») l'intervallo raddoppia (fino a 8×) e torna giù piano dopo 20 risposte pulite. Il controllo dei wallet ha una corsia prioritaria: passa davanti al calcolo dei punteggi della classifica.
- **Firme a «confirmed»** (~1 s dopo il blocco) invece di «finalized» (~13 s). Se una transazione è confermata ma non ancora leggibile, la rileggiamo dopo 1 s invece di perderla.
- **Controlli in parallelo:** mercato (DexScreener + curva Pump.fun), autorità mint/freeze (in cache 30 min, senza aspettare RugCheck, che per le copie non conta) e quote Jupiter d'acquisto partono insieme; la quote viene riusata per l'ordine. Sulla curva Pump.fun standard non chiediamo la seconda quote «di vendita»: il programma ricompra sempre i token (i blocchi mint/freeze/Token-2022 restano). L'età del token si cerca solo se il filtro anti-sniper è acceso.
- **Latenza misurata:** nel diario «copiato dopo N s: visto dopo X s, controlli ed esecuzione Y s» (dal blocco del trader alla nostra copia) e nella scheda «Cosa sta facendo adesso» la media delle ultime 30 copie. Ritardo massimo (120 s) e inseguimento del prezzo (15%) invariati.

## 9k. Notifiche sul telefono (dalla cache v41)

Il bot può mandarti una notifica quando **copia un trade** (es. «Copiato gar0u: ho comprato 0,05 SOL di $Huang (dopo 4 s)») e, se vuoi, quando **chiude una copia**, scatta lo **stop-loss** o fa una **presa di profitto**. Il titolo dice se è SIM o REALE. Usa il Web Push standard (gratis, nessun servizio a pagamento).

**Su iPhone (iOS 16.4 o successivo):**
1. Apri il bot in **Safari** → tocca **Condividi** → **Aggiungi alla schermata Home**.
2. Apri **GrokBot dall'icona** sulla schermata Home (non da Safari) ed entra con il PIN.
3. Nella Home, scheda «🔔 Notifiche sul telefono», tocca **Attiva notifiche** → **Consenti**.
4. Tocca **Invia una prova**; con gli interruttori scegli quali avvisi ricevere (valgono per tutti i dispositivi iscritti).

Se avevi risposto «Non consentire»: Impostazioni dell'iPhone → Notifiche → GrokBot → Consenti notifiche. Toccando una notifica si apre l'app.

Sicurezza: le chiavi VAPID sono generate dal server alla prima accensione e stanno solo nell'archivio cifrato della cartella dati (`push.json`, mai in git). Iscrizione, preferenze e prova richiedono la sessione con PIN e il token CSRF come gli altri comandi; si accettano solo indirizzi dei servizi push ufficiali (Apple, Google, Mozilla, Microsoft), massimo 10 dispositivi, quelli scaduti si cancellano da soli.

## 9l. Correzioni del 1/12/2026 (dalla cache v42)

- **Dopo una pausa o un riavvio** il bot riparte dalle firme di adesso: le operazioni fatte dai trader mentre era fermo (anche ore) non vengono più lette una per una né scritte nel diario come «troppo tardi». Unica eccezione: se c'è una copia aperta di quel trader, leggiamo le sue ultime firme solo per non perdere una sua vendita.
- **Rete di sicurezza ogni 8 s** anche per i wallet coperti dal websocket (prima 15 s, e con il rallentamento per i 429 fino a 2 minuti); il rallentamento ora arriva al massimo a 4× e conta solo i 429 del controllo wallet, non quelli del calcolo punteggi.
- **Diario più pulito:** operazioni non-swap, vendite di token che non abbiamo copiato e operazioni vecchie saltate si accorpano in una riga con il conteggio («ha fatto 12 operazioni…», «ha venduto in 5 volte il token…»).
- **Inseguimento sulla curva Pump.fun:** il +15% si misura rispetto al prezzo subito DOPO l'acquisto del trader (letto dal saldo della curva nella sua transazione), non rispetto al suo prezzo medio. Prima un acquisto grosso a inizio curva (es. 4 SOL: +12% causato da lui stesso) sembrava già inseguimento.
- Nota: molte «transazioni» che si vedono su un wallet nell'esploratore non sono sue (spam, piccoli invii che lo citano): il bot considera solo quelle **firmate dal trader**.

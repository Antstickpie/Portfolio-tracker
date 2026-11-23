import { Injectable, signal, computed, effect, untracked } from '@angular/core';
import { Transaction } from '../models/transaction.model';
import { MappingTemplate } from '../models/mapping-template.model';
import { TickerConfig } from '../models/ticker-config.model';
import { PortfolioPosition } from '../models/portfolio-position.model';
import { PersonPortfolioSummary } from '../models/portfolio-summary.model';
import { SimulatedTransaction } from '../models/simulated-transaction.model';

declare var google: any;

@Injectable({
  providedIn: 'root',
})
export class PortfolioService {
  // Signals for state
  public transactions = signal<Transaction[]>([]);
  public simulatedTransactions = signal<SimulatedTransaction[]>([]);
  public isSimulationModeActive = signal<boolean>(false);

  public calculateSimulatedFees(sim: SimulatedTransaction): number {
    if (sim.feesType === 'none') return 0;
    if (sim.feesType === 'bps') return sim.shares * sim.price * 0.0025; // 0.25%
    return sim.feesVal || 0;
  }

  public effectiveTransactions = computed<Transaction[]>(() => {
    const real = this.transactions();
    const sims = this.simulatedTransactions();
    const convertedSims = sims.map(s => {
      const fees = this.calculateSimulatedFees(s);
      const totalAmount = s.shares * s.price; // Cost basis without fees
      
      const quantity = s.shares;
      let personAShares = 0;
      let personBShares = 0;
      let personACostBasis = 0;
      let personBCostBasis = 0;

      if (s.account === 'A') {
        personAShares = s.shares;
        personACostBasis = totalAmount;
      } else {
        personBShares = s.shares;
        personBCostBasis = totalAmount;
      }

      const tickerUpper = s.ticker.toUpperCase().trim();
      const tickerCurrency = this.tickerConfigs()[tickerUpper]?.priceCurrency || 'USD';

      return {
        id: 'sim-' + s.id,
        date: this.formatLocalDate(new Date()), // today
        ticker: tickerUpper,
        type: s.type,
        price: s.price,
        quantity: quantity,
        totalAmount: totalAmount,
        currency: tickerCurrency,
        personAShares,
        personBShares,
        personACostBasis,
        personBCostBasis,
        source: 'Simulation',
        _isSimulated: true
      } as any;
    });

    return [...real, ...convertedSims];
  });

  public activeTransactions = computed<Transaction[]>(() => {
    return this.isSimulationModeActive() ? this.effectiveTransactions() : this.transactions();
  });
  public templates = signal<MappingTemplate[]>([]);
  public tickerConfigs = signal<Record<string, TickerConfig>>({});
  public exchangeRates = signal<Record<string, number>>({});
  public historicalPrices = signal<Record<string, Record<string, number>>>({});
  public visibleCurrencies = signal<string[]>(['EUR', 'USD']);
  public customSectors = signal<string[]>(['Technology', 'Financials', 'Healthcare', 'Consumer', 'Energy', 'Industrials', 'ETFs', 'Chips', 'Tech (Mag 7)', 'Crypto', 'Other', 'SPAC']);
  public dateFrom = signal<string>('');
  public dateTo = signal<string>('');
  public isAllTimeActive = computed(() => {
    const from = this.dateFrom();
    const to = this.dateTo();
    if (!from && !to) return true;
    const txs = this.activeTransactions();
    if (txs.length === 0) return true;
    const dates = txs.map(t => t.date ? t.date.slice(0, 10) : '').filter(Boolean).sort();
    if (dates.length === 0) return true;
    return from === dates[0] && to === dates[dates.length - 1];
  });
  public isPastPeriodActive = computed(() => {
    const to = this.dateTo();
    if (!to) return false;
    // Get calendar year of the end filter date
    const toYear = new Date(to).getFullYear();
    const currentYear = new Date().getFullYear();
    return toYear < currentYear;
  });
  public dateFormat = signal<string>('MMMM d, yyyy');
  public yearBasis = signal<'calendar' | 'financial'>('calendar');
  public financialYearStartMonth = signal<number>(4);
  public financialYearStartDay = signal<number>(6);

  public useProperSectors = signal<boolean>(false);
  public splitAdjustedSources = signal<string[]>([]);
  public costBasisMethod = signal<'fifo' | 'avg'>('fifo');
  public disabledSources = signal<string[]>([]);
  public defaultCurrency = signal<string>('EUR');
  public formatLocalDate(d: Date = new Date()): string {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  public wishlist = signal<string[]>([]);
  public displayCurrency = signal<string>('native');
  public numberFormat = signal<string>('1,234.56');
  public static readonly DEFAULT_MARKET_PROXY = 'https://script.google.com/macros/s/AKfycbwpBOCeky8fwyvjhDGlwOtsquReafTp5RV7VmVFvyRwSNHMPZK6Dxe8PHS6XMZk8AUO7w/exec';
  public marketProxyUrl = signal<string>(PortfolioService.DEFAULT_MARKET_PROXY);
  public taxRate = signal<number | null>(null);
  public taxExemptionLimit = signal<number | null>(null);
  public taxExemptionCurrency = signal<string>('EUR');
  public lastRefreshTime = signal<number | null>(null);
  public lastRatesRefreshTime = signal<number | null>(null);
  public isSyncing = signal<boolean>(false);
  public theme = signal<'dark' | 'light'>('dark');
  public nextSyncCountdown = signal<string>('3m 00s');
  private isFetchingPrices = false;

  // Predefined map of sectors for autodiscovery
  public sectorMap: Record<string, string> = {
    // Tech (Mag 7)
    'AAPL': 'Tech (Mag 7)',
    'MSFT': 'Tech (Mag 7)',
    'GOOG': 'Tech (Mag 7)',
    'GOOGL': 'Tech (Mag 7)',
    'META': 'Tech (Mag 7)',
    'AMZN': 'Tech (Mag 7)',
    'TSLA': 'Tech (Mag 7)',
    'NFLX': 'Tech (Mag 7)',

    // Chips
    'NVDA': 'Chips',
    'AMD': 'Chips',
    'TSM': 'Chips',
    'ASML': 'Chips',
    'AVGO': 'Chips',
    'WDC': 'Chips',
    'SNDK': 'Chips',
    'MU': 'Chips',
    'INTC': 'Chips',
    'QCOM': 'Chips',
    'SECO': 'Chips',
    'SEC0': 'Chips',
    'SKHY': 'Chips',

    // AI
    'PLTR': 'AI',

    // SaaS
    'NOW': 'SaaS',
    'CRM': 'SaaS',

    // ETFs
    'VUAA': 'ETFs',
    'I500': 'ETFs',
    'SPY': 'ETFs',
    'VOO': 'ETFs',
    'QQQ': 'ETFs',
    'IVV': 'ETFs',
    'VTI': 'ETFs',

    // SPAC
    'SPCX': 'SPAC',

    // Consumer
    'COKE': 'Consumer',
    'ELF': 'Consumer',
    'KO': 'Consumer',
    'PEP': 'Consumer',
    'WMT': 'Consumer',
    'DIS': 'Consumer',

    // Financials
    'JPM': 'Financials',
    'BAC': 'Financials',
    'WFC': 'Financials',
    'MS': 'Financials',
    'GS': 'Financials',
    'V': 'Financials',
    'MA': 'Financials',
    'PYPL': 'Financials',
    'SOFI': 'Financials',
    'DB': 'Financials',
    'CS': 'Financials',
    'T': 'Financials',
    'VZ': 'Financials',
  };

  // Predefined map of company names for autodiscovery
  public companyNameMap: Record<string, string> = {
    'AAPL': 'Apple Inc.',
    'MSFT': 'Microsoft Corporation',
    'GOOG': 'Alphabet Inc. (Class C)',
    'GOOGL': 'Alphabet Inc. (Class A)',
    'META': 'Meta Platforms, Inc.',
    'AMZN': 'Amazon.com, Inc.',
    'TSLA': 'Tesla, Inc.',
    'NFLX': 'Netflix, Inc.',
    'NVDA': 'NVIDIA Corporation',
    'AMD': 'Advanced Micro Devices, Inc.',
    'TSM': 'Taiwan Semiconductor Manufacturing',
    'ASML': 'ASML Holding N.V.',
    'AVGO': 'Broadcom Inc.',
    'WDC': 'Western Digital Corporation',
    'SNDK': 'SanDisk Corporation',
    'MU': 'Micron Technology, Inc.',
    'INTC': 'Intel Corporation',
    'QCOM': 'Qualcomm Incorporated',
    'SECO': 'SECO S.p.A.',
    'SEC0': 'SECO S.p.A.',
    'SKHY': 'SK Hynix, Inc.',
    'PLTR': 'Palantir Technologies Inc.',
    'NOW': 'ServiceNow, Inc.',
    'CRM': 'Salesforce, Inc.',
    'VUAA': 'Vanguard S&P 500 UCITS ETF',
    'I500': 'iShares S&P 500 UCITS ETF',
    'SPY': 'SPDR S&P 500 ETF Trust',
    'VOO': 'Vanguard S&P 500 ETF',
    'QQQ': 'Invesco QQQ Trust',
    'IVV': 'iShares Core S&P 500 ETF',
    'VTI': 'Vanguard Total Stock Market ETF',
    'SPCX': 'The SPAC and New Issue ETF',
    'COKE': 'Coca-Cola Consolidated, Inc.',
    'ELF': 'e.l.f. Beauty, Inc.',
    'KO': 'The Coca-Cola Company',
    'PEP': 'PepsiCo, Inc.',
    'WMT': 'Walmart Inc.',
    'DIS': 'The Walt Disney Company',
    'JPM': 'JPMorgan Chase & Co.',
    'BAC': 'Bank of America Corporation',
    'WFC': 'Wells Fargo & Company',
    'MS': 'Morgan Stanley',
    'GS': 'The Goldman Sachs Group, Inc.',
    'V': 'Visa Inc.',
    'MA': 'Mastercard Incorporated',
    'PYPL': 'PayPal Holdings, Inc.',
    'SOFI': 'SoFi Technologies, Inc.',
    'DB': 'Deutsche Bank AG',
    'CS': 'Credit Suisse Group AG',
    'T': 'AT&T Inc.',
    'VZ': 'Verizon Communications Inc.',
  };

  public getTickerSector(ticker: string, storedSector?: string): string {
    const clean = ticker.replace(/\..*$/, '').toUpperCase().trim();
    const full = ticker.toUpperCase().trim();
    const config = this.tickerConfigs()[full] || this.tickerConfigs()[clean];
    if (this.useProperSectors()) {
      return storedSector || config?.sector || 'Other';
    } else {
      return config?.customSector || this.sectorMap[clean] || 'Other';
    }
  }

  public getTickerName(ticker: string, storedName?: string): string {
    const clean = ticker.replace(/\..*$/, '').toUpperCase().trim();
    const full = ticker.toUpperCase().trim();
    if (!this.useProperSectors()) {
      return this.companyNameMap[clean] || ticker;
    }
    const config = this.tickerConfigs()[full] || this.tickerConfigs()[clean];
    return storedName || config?.name || ticker;
  }

  public getTickerCurrentPrice(ticker: string): number {
    const t = ticker.toUpperCase().trim();
    return this.tickerConfigs()[t]?.currentPrice || 0;
  }



  public getLogoData(ticker: string): string {
    const clean = ticker.toUpperCase().trim();
    const config = this.tickerConfigs()[clean];
    if (config?.logoData) {
      return config.logoData;
    }
    return `https://images.financialmodelingprep.com/symbol/${clean.split('.')[0]}.png`;
  }

  public cleanTickerConfigs() {
    const active = new Set(this.allTickers().map(t => t.toUpperCase()));
    const configs = { ...this.tickerConfigs() };
    let changed = false;
    Object.keys(configs).forEach((t) => {
      if (!active.has(t)) {
        const c = configs[t];
        // Only delete if it has no custom overrides or configs to preserve settings
        if (c && !c.yahooSymbol && !c.customSector && !c.splits?.length && !c.notFound && !c.splitRatio) {
          delete configs[t];
          changed = true;
        }
      }
    });
    if (changed) {
      this.tickerConfigs.set(configs);
      this.saveToStorage();
    }
  }
  
  public googleClientId = signal<string>('309949315167-dvuguf67papta8jlu9hjdgljccli6njo.apps.googleusercontent.com');
  public googleFileName = signal<string>('portfolio_tracker_transactions.json');
  public autoSyncGoogleDrive = signal<boolean>(true);
  public activeTokenSignal = signal<string | null>(null);
  public isGoogleConnected = signal<boolean>(false);
  public isGoogleSyncing = signal<boolean>(false);
  public syncAction = signal<'idle' | 'push' | 'pull'>('idle');
  public lastGoogleSyncTime = signal<number | null>(null);
  public googleUserEmail = signal<string | null>(null);
  public lastUpdated = signal<number>(0);

  private driveToken: string | null = null;
  private tokenClient: any = null;
  private driveFileIdCache: { name: string; id: string } | null = null;
  private pendingGoogleDriveAction: (() => Promise<void> | void) | null = null;
  private readonly GDRIVE_TOKEN_KEY = 'pt_gdrive_token';
  private readonly GDRIVE_USER_KEY = 'pt_gdrive_user';
  private lastSyncedJsonHash: string | null = null;
  private failedTickers = new Set<string>();
  private lastFetchTimeMap = new Map<string, number>();
  private lastDailyFetchMap = new Map<string, string>();
  private maxFetchedRangeLevelMap = new Map<string, number>();

  // Dynamic list of portfolio owners/persons. Default is single owner.
  public persons = signal<string[]>(['Person 1']);
  public personAName = computed(() => this.persons()[0] || 'Person 1');
  public personBName = computed(() => this.persons()[1] || '');

  public addPerson(name?: string) {
    const list = this.persons();
    const newName = name || `Person ${list.length + 1}`;
    this.persons.set([...list, newName]);
    this.saveToStorage();
  }

  public updatePersonName(index: number, name: string) {
    const list = [...this.persons()];
    if (index >= 0 && index < list.length) {
      list[index] = name;
      this.persons.set(list);
      this.saveToStorage();
    }
  }

  public removePerson(index: number) {
    const list = [...this.persons()];
    if (list.length > 1 && index >= 0 && index < list.length) {
      list.splice(index, 1);
      this.persons.set(list);
      this.saveToStorage();
    }
  }

  public showNameColumn = signal<boolean>(false);
  public showNameHoldings = signal<boolean>(false);
  public showNameRealized = signal<boolean>(false);
  public showNameTransactions = signal<boolean>(false);
  public showNameWishlist = signal<boolean>(false);
  public showPeRatio = signal<boolean>(true);
  public showPeWishlist = signal<boolean>(false);
  public peThresholds = signal<number[]>([15, 25, 40]);

  constructor() {
    this.loadFromStorage();
    this.initGoogleAuthIfPossible();
    const savedTheme = (localStorage.getItem('pt_theme') as 'dark' | 'light') || 'dark';
    this.theme.set(savedTheme);
    this.applyTheme(savedTheme);

    // Default to active year basis range (Calendar Year or Financial Year) if no dates set
    if (!this.dateFrom() || !this.dateTo()) {
      const defaultRange = this.getYearRange(0);
      if (!this.dateFrom()) this.dateFrom.set(defaultRange.from);
      if (!this.dateTo()) this.dateTo.set(defaultRange.to);
    }

    // Auto-refresh cloud sync & prices when returning to app (focus, tab switch, mobile unlock)
    if (typeof window !== 'undefined') {
      const handleReturnToApp = () => {
        this.checkForCloudUpdatesSilent();
        const last = this.lastRefreshTime();
        const now = Date.now();
        if (!last || (now - last > 3 * 60 * 1000)) {
          if (typeof navigator !== 'undefined' && navigator.onLine) {
            this.refreshMarketData(false);
          }
        }
      };

      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') handleReturnToApp();
        });
      }

      // Check for cloud updates 1 second after app startup
      setTimeout(() => {
        this.checkForCloudUpdatesSilent();
      }, 1000);
    }


    effect(() => {
      const activePairs = this.getExchangeRatePairs();
      const currentRates = this.exchangeRates();
      
      let modified = false;
      const updated = { ...currentRates };
      
      Object.keys(updated).forEach(key => {
        if (!activePairs.includes(key)) {
          delete updated[key];
          modified = true;
        }
      });
      
      activePairs.forEach(key => {
        if (updated[key] === undefined) {
          if (key === 'EUR/USD') updated[key] = 1.14;
          else if (key === 'USD/EUR') updated[key] = 0.8772;
          else {
            updated[key] = 1.0;
          }
          modified = true;
        }
      });
      
      if (modified) {
        setTimeout(() => {
          this.exchangeRates.set(updated);
          this.saveToStorage();
        }, 0);
      }
    });

    this.cleanTickerConfigs();
    if (localStorage.getItem('pt_transactions') === null) {
      this.loadMockData();
    }
    


    if (this.templates().length === 0) {
      this.templates.set([
        {
          name: 'Trading212 Export',
          delimiter: ',',
          hasHeader: true,
          mappings: { date: 0, ticker: 3, type: 1, quantity: 5, price: 6, totalAmount: 9, currency: 7, fxRate: 10 }
        },
        {
          name: 'Revolut Statement',
          delimiter: ',',
          hasHeader: true,
          mappings: { date: 0, ticker: 1, type: 2, quantity: 3, price: 4, totalAmount: 5, currency: 6, fxRate: 7 }
        },
        {
          name: 'Vested Statement',
          delimiter: ',',
          hasHeader: true,
          mappings: { date: 0, time: 1, ticker: 3, type: 4, quantity: 6, price: 7, totalAmount: 8, currency: -1, fxRate: -1, fees: 9 }
        }
      ]);
      this.saveToStorage();
    } else {
      const current = this.templates();
      if (!current.some(t => t.name === 'Vested Statement')) {
        this.templates.set([
          ...current,
          {
            name: 'Vested Statement',
            delimiter: ',',
            hasHeader: true,
            mappings: { date: 0, time: 1, ticker: 3, type: 4, quantity: 6, price: 7, totalAmount: 8, currency: -1, fxRate: -1, fees: 9 }
          }
        ]);
        this.saveToStorage();
      }
    }

    // Smart auto-refresh prices and countdown loop (runs every second)
    setInterval(() => {
      this.updateNextSyncCountdown();
    }, 1000);
  }

  private updateNextSyncCountdown() {
    if (this.isSyncing()) {
      this.nextSyncCountdown.set('Syncing...');
      return;
    }
    const last = this.lastRefreshTime();
    const intervalMs = 3 * 60 * 1000;
    if (!last) {
      const now = Date.now();
      this.lastRefreshTime.set(now);
      localStorage.setItem('pt_last_refresh_time', now.toString());
      this.refreshMarketData(false);
      this.nextSyncCountdown.set('3m 00s');
      return;
    }
    const elapsed = Date.now() - last;
    if (elapsed >= intervalMs) {
      this.refreshMarketData(false);
      this.nextSyncCountdown.set('3m 00s');
    } else {
      const remaining = Math.max(0, intervalMs - elapsed);
      const minutes = Math.floor(remaining / 60000);
      const seconds = Math.floor((remaining % 60000) / 1000);
      this.nextSyncCountdown.set(`${minutes}m ${seconds.toString().padStart(2, '0')}s`);
    }
  }

  public sanitizeTransactions(list: Transaction[]): Transaction[] {
    return list.map(tx => {
      if (tx.ticker && (tx.type === 'BUY' || tx.type === 'SELL')) {
        const expectedTotal = tx.quantity * tx.price;
        if (expectedTotal > 0 && tx.totalAmount > 0) {
          const diffPct = Math.abs(tx.totalAmount - expectedTotal) / expectedTotal;
          if (diffPct > 0.02) { // Currency mismatch detected (> 2%)
            const ratio = expectedTotal / tx.totalAmount;
            return {
              ...tx,
              totalAmount: parseFloat(expectedTotal.toFixed(2)),
              personACostBasis: parseFloat((tx.personACostBasis * ratio).toFixed(2)),
              personBCostBasis: parseFloat((tx.personBCostBasis * ratio).toFixed(2)),
              fxRate: tx.fxRate && tx.fxRate !== 1.0 ? tx.fxRate : parseFloat((1 / ratio).toFixed(4))
            };
          }
        }
      }
      return tx;
    });
  }

  public loadFromStorage() {
    try {
      const txs = localStorage.getItem('pt_transactions');
      if (txs) {
        let list = JSON.parse(txs) as Transaction[];
        
        // Migrate legacy database values to version 2.0 (transaction currency standard)
        const dbVersion = localStorage.getItem('pt_db_version');
        if (dbVersion !== '2.0') {
          list = list.map(tx => {
            if (tx.fxRate && tx.fxRate > 0.0001 && tx.fxRate !== 1.0 && tx.ticker) {
              const newTotal = parseFloat((tx.totalAmount / tx.fxRate).toFixed(2));
              const newBCost = parseFloat((tx.personBCostBasis / tx.fxRate).toFixed(2));
              const newACost = parseFloat((tx.personACostBasis / tx.fxRate).toFixed(2));
              return {
                ...tx,
                totalAmount: newTotal,
                personBCostBasis: newBCost,
                personACostBasis: newACost
              };
            }
            return tx;
          });
        }
        
        list = this.deduplicateTransactionsList(list);
        const sanitized = this.sanitizeTransactions(list);
        const divMigrated = localStorage.getItem('pt_dividend_splits_auto_recalculated_v1');
        let finalTxs = sanitized;
        if (!divMigrated) {
          finalTxs = this.applyDividendSplits(sanitized, true);
          localStorage.setItem('pt_dividend_splits_auto_recalculated_v1', 'true');
        }
        this.transactions.set(finalTxs);
        
        if (JSON.stringify(list) !== JSON.stringify(finalTxs) || dbVersion !== '2.0') {
          localStorage.setItem('pt_transactions', JSON.stringify(finalTxs));
          localStorage.setItem('pt_db_version', '2.0');
        }
      }
      const tmpl = localStorage.getItem('pt_templates');
      if (tmpl) this.templates.set(JSON.parse(tmpl));

      let meta = localStorage.getItem('pt_ticker_configs');
      if (!meta) {
        meta = localStorage.getItem('pt_ticker_meta');
      }
      if (meta) {
        this.tickerConfigs.set(JSON.parse(meta));
        // Migrate old splitRatio/splitDate to splits[] array
        const configs = this.tickerConfigs();
        let migrated = false;
        const updatedCfg = { ...configs };
        Object.entries(updatedCfg).forEach(([key, cfg]) => {
          if (cfg.splitRatio && (!cfg.splits || cfg.splits.length === 0)) {
            updatedCfg[key] = { ...cfg, splits: [{ date: cfg.splitDate || '', ratio: cfg.splitRatio }] };
            migrated = true;
          }
        });
        // Clean any accidental forex symbols (e.g. USDEUR=X) from tickerConfigs
        Object.keys(updatedCfg).forEach(key => {
          if (key.includes('=X') || /^[A-Z]{3}\/[A-Z]{3}$/.test(key)) {
            delete updatedCfg[key];
            migrated = true;
          }
        });
        if (migrated) {
          this.tickerConfigs.set(updatedCfg);
        }
      }

      const storedPersons = localStorage.getItem('pt_persons');
      if (storedPersons) {
        try {
          const parsed = JSON.parse(storedPersons);
          if (Array.isArray(parsed) && parsed.length > 0) {
            const normalized = parsed.map((p: any) => typeof p === 'string' ? p : (p?.name || 'Person'));
            this.persons.set(normalized);
          }
        } catch (e) {}
      } else {
        const pA = localStorage.getItem('pt_person_a_name');
        const pB = localStorage.getItem('pt_person_b_name');
        if (pB && pB.trim()) {
          this.persons.set([pA || 'Person 1', pB]);
        } else if (pA && pA.trim()) {
          this.persons.set([pA]);
        } else {
          this.persons.set(['Person 1']);
        }
      }

      const df = localStorage.getItem('pt_date_format');
      if (df) this.dateFormat.set(df);

      const numFmt = localStorage.getItem('pt_number_format');
      if (numFmt) this.numberFormat.set(numFmt);

      const snc = localStorage.getItem('pt_show_name_column');
      if (snc) this.showNameColumn.set(snc === 'true');

      const snh = localStorage.getItem('pt_show_name_holdings');
      if (snh) this.showNameHoldings.set(snh === 'true');

      const snr = localStorage.getItem('pt_show_name_realized');
      if (snr) this.showNameRealized.set(snr === 'true');

      const snt = localStorage.getItem('pt_show_name_transactions');
      if (snt) this.showNameTransactions.set(snt === 'true');

      const snw = localStorage.getItem('pt_show_name_wishlist');
      if (snw) this.showNameWishlist.set(snw === 'true');

      const spw = localStorage.getItem('pt_show_pe_wishlist');
      if (spw) this.showPeWishlist.set(spw === 'true');

      const spr = localStorage.getItem('pt_show_pe_ratio');
      if (spr !== null) {
        this.showPeRatio.set(spr !== 'false');
      } else {
        this.showPeRatio.set(true);
      }

      const savedPeStops = localStorage.getItem('pt_pe_thresholds');
      if (savedPeStops) {
        try {
          const parsed = JSON.parse(savedPeStops);
          if (Array.isArray(parsed) && parsed.length > 0) {
            this.peThresholds.set(parsed.map(Number).filter(n => !isNaN(n) && n > 0).sort((a, b) => a - b));
          }
        } catch (e) {}
      }

      const savedRates = localStorage.getItem('pt_exchange_rates');
      if (savedRates) {
        this.exchangeRates.set(JSON.parse(savedRates));
      } else {
        const defaults = {
          'EUR/USD': 1.14,
          'USD/EUR': 0.8772,
          'GBP/USD': 1.28,
          'USD/GBP': 0.78,
          'EUR/GBP': 0.85,
          'GBP/EUR': 1.18
        };
        this.exchangeRates.set(defaults);
        localStorage.setItem('pt_exchange_rates', JSON.stringify(defaults));
      }
      const ups = localStorage.getItem('pt_use_proper_sectors');
      if (ups) this.useProperSectors.set(ups === 'true');

      const cs = localStorage.getItem('pt_custom_sectors');
      if (cs) this.customSectors.set(JSON.parse(cs));

      const vc = localStorage.getItem('pt_visible_currencies');
      if (vc) this.visibleCurrencies.set(JSON.parse(vc));

      // Load persisted fetch maps
      const ldfm = localStorage.getItem('pt_last_daily_fetch_map');
      if (ldfm) {
        try {
          const obj = JSON.parse(ldfm) as Record<string, string>;
          this.lastDailyFetchMap = new Map(Object.entries(obj));
        } catch (e) {
          console.error('Failed to parse lastDailyFetchMap', e);
        }
      }

      const mfrlm = localStorage.getItem('pt_max_fetched_range_level_map');
      if (mfrlm) {
        try {
          const obj = JSON.parse(mfrlm) as Record<string, number>;
          this.maxFetchedRangeLevelMap = new Map(Object.entries(obj).map(([k, v]) => [k, Number(v)]));
        } catch (e) {
          console.error('Failed to parse maxFetchedRangeLevelMap', e);
        }
      }

      const savedHist = localStorage.getItem('pt_historical_prices');
      if (savedHist) {
        try {
          const hist = JSON.parse(savedHist) as Record<string, Record<string, number>>;
          const configs = this.tickerConfigs();
          let histModified = false;
          Object.entries(configs).forEach(([tkr, cfg]) => {
            const tickerCache = hist[tkr];
            if (!tickerCache || !cfg) return;
            const effectiveSplits: { date?: string; ratio: number }[] = [];
            if (cfg.splits && cfg.splits.length > 0) effectiveSplits.push(...cfg.splits);
            if (cfg.splitRatio && cfg.splitRatio > 1) {
              if (!effectiveSplits.some(s => s.ratio === cfg.splitRatio)) {
                effectiveSplits.push({ date: cfg.splitDate, ratio: cfg.splitRatio });
              }
            }
            for (const sp of effectiveSplits) {
              if (!sp.ratio || sp.ratio <= 1) continue;
              const spDate = sp.date ? this.normalizeDateYMD(sp.date) : '';
              const refPrice = cfg.currentPrice > 0 ? cfg.currentPrice : 0;
              if (refPrice <= 0) continue;

              Object.keys(tickerCache).forEach(d => {
                if (!spDate || d <= spDate) {
                  const cachedVal = tickerCache[d];
                  if (cachedVal > refPrice * 2.5) {
                    tickerCache[d] = parseFloat((cachedVal / sp.ratio).toFixed(4));
                    histModified = true;
                  }
                }
              });
            }
          });
          if (histModified) {
            localStorage.setItem('pt_historical_prices', JSON.stringify(hist));
          }
          this.historicalPrices.set(hist);
        } catch (e) {
          console.error('Failed to parse pt_historical_prices', e);
        }
      }

      const yb = localStorage.getItem('pt_year_basis');
      if (yb) this.yearBasis.set(yb as 'calendar' | 'financial');

      const fysm = localStorage.getItem('pt_fy_start_month');
      if (fysm) this.financialYearStartMonth.set(parseInt(fysm, 10));

      const fysd = localStorage.getItem('pt_fy_start_day');
      if (fysd) this.financialYearStartDay.set(parseInt(fysd, 10));

      const cid = localStorage.getItem('pt_google_client_id');
      if (cid) this.googleClientId.set(cid);

      const fn = localStorage.getItem('pt_google_file_name');
      if (fn) this.googleFileName.set(fn);

      const asgd = localStorage.getItem('pt_auto_sync_google_drive');
      if (asgd !== null) this.autoSyncGoogleDrive.set(asgd === 'true');

      const savedEmail = localStorage.getItem(this.GDRIVE_USER_KEY) || localStorage.getItem('pt_google_user_email');
      if (savedEmail) this.googleUserEmail.set(savedEmail);

      const gsync = localStorage.getItem('pt_last_google_sync');
      if (gsync) this.lastGoogleSyncTime.set(parseInt(gsync, 10));

      if (this.getValidDriveToken()) {
        this.isGoogleConnected.set(true);
        if (!this.googleUserEmail()) {
          this.fetchGoogleAccountProfile();
        }
      } else if (localStorage.getItem('pt_google_connected') === 'true' && savedEmail) {
        this.isGoogleConnected.set(true);
      }

      const sas = localStorage.getItem('pt_split_adjusted_sources');
      if (sas) this.splitAdjustedSources.set(JSON.parse(sas));

      const cbm = localStorage.getItem('pt_cost_basis_method');
      if (cbm === 'fifo' || cbm === 'avg') this.costBasisMethod.set(cbm);

      const ds = localStorage.getItem('pt_disabled_sources');
      if (ds) this.disabledSources.set(JSON.parse(ds));

      const defCurr = localStorage.getItem('pt_default_currency');
      if (defCurr) this.defaultCurrency.set(defCurr);

      const dispCurr = localStorage.getItem('pt_display_currency');
      if (dispCurr) this.displayCurrency.set(dispCurr);

      const lrt = localStorage.getItem('pt_last_refresh_time');
      if (lrt) this.lastRefreshTime.set(parseInt(lrt, 10));

      const lrrt = localStorage.getItem('pt_last_rates_refresh_time');
      if (lrrt) this.lastRatesRefreshTime.set(parseInt(lrrt, 10));

      const lu = localStorage.getItem('pt_last_updated');
      if (lu) this.lastUpdated.set(parseInt(lu, 10));

      const mpUrl = localStorage.getItem('pt_market_proxy_url');
      if (mpUrl !== null) this.marketProxyUrl.set(mpUrl || PortfolioService.DEFAULT_MARKET_PROXY);

      const tr = localStorage.getItem('pt_tax_rate');
      if (tr !== null && tr !== '') this.taxRate.set(parseFloat(tr));
      else this.taxRate.set(null);

      const tel = localStorage.getItem('pt_tax_exemption_limit');
      if (tel !== null && tel !== '') this.taxExemptionLimit.set(parseFloat(tel));
      else this.taxExemptionLimit.set(null);

      const tec = localStorage.getItem('pt_tax_exemption_currency');
      if (tec) this.taxExemptionCurrency.set(tec);

      const sims = localStorage.getItem('pt_simulated_transactions');
      if (sims) this.simulatedTransactions.set(JSON.parse(sims));

      const sma = localStorage.getItem('pt_simulation_mode_active');
      if (sma) this.isSimulationModeActive.set(sma === 'true');

      const wl = localStorage.getItem('pt_wishlist');
      if (wl) {
        try {
          this.wishlist.set(JSON.parse(wl));
        } catch (e) {}
      }
    } catch (e) {
      console.error('Failed to load portfolio tracker data from localStorage', e);
    }
  }

  public saveToStorage() {
    this.lastUpdated.set(Date.now());
    localStorage.setItem('pt_last_updated', this.lastUpdated().toString());

    localStorage.setItem('pt_transactions', JSON.stringify(this.transactions()));
    localStorage.setItem('pt_templates', JSON.stringify(this.templates()));
    localStorage.setItem('pt_ticker_configs', JSON.stringify(this.tickerConfigs()));
    localStorage.setItem('pt_wishlist', JSON.stringify(this.wishlist()));
    localStorage.setItem('pt_exchange_rates', JSON.stringify(this.exchangeRates()));
    localStorage.setItem('pt_historical_prices', JSON.stringify(this.historicalPrices()));
    localStorage.setItem('pt_custom_sectors', JSON.stringify(this.customSectors()));
    localStorage.setItem('pt_visible_currencies', JSON.stringify(this.visibleCurrencies()));
    localStorage.setItem('pt_use_proper_sectors', this.useProperSectors().toString());

    localStorage.setItem('pt_persons', JSON.stringify(this.persons()));
    localStorage.setItem('pt_date_format', this.dateFormat());
    localStorage.setItem('pt_number_format', this.numberFormat());

    // Persist fetch maps
    const ldfmObj: Record<string, string> = {};
    this.lastDailyFetchMap.forEach((value, key) => {
      ldfmObj[key] = value;
    });
    localStorage.setItem('pt_last_daily_fetch_map', JSON.stringify(ldfmObj));

    const mfrlmObj: Record<string, number> = {};
    this.maxFetchedRangeLevelMap.forEach((value, key) => {
      mfrlmObj[key] = value;
    });
    localStorage.setItem('pt_max_fetched_range_level_map', JSON.stringify(mfrlmObj));

    localStorage.setItem('pt_year_basis', this.yearBasis());
    localStorage.setItem('pt_fy_start_month', this.financialYearStartMonth().toString());
    localStorage.setItem('pt_fy_start_day', this.financialYearStartDay().toString());
    localStorage.setItem('pt_show_name_column', this.showNameColumn().toString());
    localStorage.setItem('pt_show_name_holdings', this.showNameHoldings().toString());
    localStorage.setItem('pt_show_name_realized', this.showNameRealized().toString());
    localStorage.setItem('pt_show_name_transactions', this.showNameTransactions().toString());
    localStorage.setItem('pt_show_name_wishlist', this.showNameWishlist().toString());
    localStorage.setItem('pt_show_pe_wishlist', this.showPeWishlist().toString());
    localStorage.setItem('pt_show_pe_ratio', this.showPeRatio().toString());
    localStorage.setItem('pt_pe_thresholds', JSON.stringify(this.peThresholds()));
    localStorage.setItem('pt_db_version', '2.0');

    localStorage.setItem('pt_google_client_id', this.googleClientId());
    localStorage.setItem('pt_google_file_name', this.googleFileName());
    localStorage.setItem('pt_auto_sync_google_drive', this.autoSyncGoogleDrive().toString());
    if (this.googleUserEmail()) {
      localStorage.setItem('pt_google_user_email', this.googleUserEmail()!);
      localStorage.setItem(this.GDRIVE_USER_KEY, this.googleUserEmail()!);
    } else {
      localStorage.removeItem('pt_google_user_email');
      localStorage.removeItem(this.GDRIVE_USER_KEY);
    }
    if (this.lastGoogleSyncTime() !== null) {
      localStorage.setItem('pt_last_google_sync', this.lastGoogleSyncTime()!.toString());
    }

    this.scheduleAutoUpload();

    localStorage.setItem('pt_default_currency', this.defaultCurrency());
    localStorage.setItem('pt_display_currency', this.displayCurrency());
    localStorage.setItem('pt_market_proxy_url', this.marketProxyUrl());
    if (this.taxRate() !== null) {
      localStorage.setItem('pt_tax_rate', this.taxRate()!.toString());
    } else {
      localStorage.removeItem('pt_tax_rate');
    }
    if (this.taxExemptionLimit() !== null) {
      localStorage.setItem('pt_tax_exemption_limit', this.taxExemptionLimit()!.toString());
    } else {
      localStorage.removeItem('pt_tax_exemption_limit');
    }
    localStorage.setItem('pt_tax_exemption_currency', this.taxExemptionCurrency());

    localStorage.setItem('pt_split_adjusted_sources', JSON.stringify(this.splitAdjustedSources()));
    localStorage.setItem('pt_cost_basis_method', this.costBasisMethod());
    localStorage.setItem('pt_disabled_sources', JSON.stringify(this.disabledSources()));
    localStorage.setItem('pt_simulated_transactions', JSON.stringify(this.simulatedTransactions()));
    localStorage.setItem('pt_simulation_mode_active', this.isSimulationModeActive().toString());
  }

  // Update a single transaction allocation and recalculate shares
  public updateTransactionAllocation(txId: string, personBShares: number, personBCostBasis: number) {
    this.transactions.update((txs) => {
      const updated = txs.map((tx) => {
        if (tx.id === txId) {
          const clampedBShares = Math.min(tx.quantity, Math.max(0, personBShares));
          const clampedBCost = Math.min(tx.totalAmount, Math.max(0, personBCostBasis));
          return {
            ...tx,
            personBShares: clampedBShares,
            personBCostBasis: clampedBCost,
            personAShares: parseFloat((tx.quantity - clampedBShares).toFixed(6)),
            personACostBasis: parseFloat((tx.totalAmount - clampedBCost).toFixed(2)),
            manualAllocation: true,
          };
        }
        return tx;
      });
      return this.sanitizeTransactions(updated);
    });
    this.saveToStorage();
  }

  // Add / Edit / Delete Transactions
  public addTransactions(newTxs: Transaction[]) {
    this.transactions.update((prev) => {
      const merged = [...prev, ...newTxs];
      // Sort chronologically by date
      const sorted = merged.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
      const sanitized = this.sanitizeTransactions(sorted);
      return this.applyDividendSplits(sanitized);
    });
    this.saveToStorage();
  }

  /**
   * Automatically calculates and applies dividend splits for all dividend transactions
   * based on who held shares of that ticker on each dividend's date.
   * If forceAll is true, even manually locked dividends will be recalculated.
   */
  public applyDividendSplits(list: Transaction[], forceAll = false): Transaction[] {
    const sorted = [...list].sort((a, b) => {
      const dateA = a.date ? a.date.slice(0, 10) : '';
      const dateB = b.date ? b.date.slice(0, 10) : '';
      if (dateA !== dateB) return dateA.localeCompare(dateB);

      const typeOrder = (t: string) => {
        const up = (t || '').toUpperCase().trim();
        if (up === 'BUY') return 1;
        if (up === 'SELL') return 2;
        if (up === 'DIVIDEND') return 3;
        return 4;
      };
      return typeOrder(a.type) - typeOrder(b.type);
    });

    const holdings = new Map<string, { sharesA: number; sharesB: number; lastSharesA: number; lastSharesB: number }>();

    return sorted.map((tx) => {
      const ticker = (tx.ticker || '').toUpperCase().trim();
      if (!ticker) return tx;

      if (!holdings.has(ticker)) {
        holdings.set(ticker, { sharesA: 0, sharesB: 0, lastSharesA: 0, lastSharesB: 0 });
      }
      const h = holdings.get(ticker)!;
      const type = (tx.type || '').toUpperCase().trim();

      if (type === 'BUY') {
        h.sharesA += (tx.personAShares || 0);
        h.sharesB += (tx.personBShares || 0);
        if (h.sharesA + h.sharesB > 0.00001) {
          h.lastSharesA = h.sharesA;
          h.lastSharesB = h.sharesB;
        }
        return tx;
      }

      if (type === 'SELL') {
        h.sharesA = Math.max(0, h.sharesA - (tx.personAShares || 0));
        h.sharesB = Math.max(0, h.sharesB - (tx.personBShares || 0));
        if (h.sharesA + h.sharesB > 0.00001) {
          h.lastSharesA = h.sharesA;
          h.lastSharesB = h.sharesB;
        }
        return tx;
      }

      if (type === 'DIVIDEND') {
        if (!forceAll && tx.manualAllocation) {
          return tx;
        }

        const totalAmount = tx.totalAmount || 0;
        const currentTotal = h.sharesA + h.sharesB;
        let ratioA = 0.5;
        let ratioB = 0.5;

        if (currentTotal > 0.00001) {
          ratioA = h.sharesA / currentTotal;
          ratioB = h.sharesB / currentTotal;
        } else {
          // If position was 0 on dividend date, check last holding balance before sale (ex-dividend holding)
          const lastTotal = h.lastSharesA + h.lastSharesB;
          if (lastTotal > 0.00001) {
            ratioA = h.lastSharesA / lastTotal;
            ratioB = h.lastSharesB / lastTotal;
          } else if (tx.personACostBasis > 0 || tx.personBCostBasis > 0) {
            const prevTotal = tx.personACostBasis + tx.personBCostBasis;
            if (prevTotal > 0) {
              ratioA = tx.personACostBasis / prevTotal;
              ratioB = tx.personBCostBasis / prevTotal;
            }
          }
        }

        const newCostA = parseFloat((totalAmount * ratioA).toFixed(2));
        const newCostB = parseFloat((totalAmount - newCostA).toFixed(2));
        const newSharesA = tx.quantity > 0 ? parseFloat((tx.quantity * ratioA).toFixed(6)) : 0;
        const newSharesB = tx.quantity > 0 ? parseFloat((tx.quantity - newSharesA).toFixed(6)) : 0;

        return {
          ...tx,
          personAShares: newSharesA,
          personBShares: newSharesB,
          personACostBasis: newCostA,
          personBCostBasis: newCostB,
          manualAllocation: forceAll ? false : tx.manualAllocation,
        };
      }

      return tx;
    });
  }

  /**
   * Recalculates all dividend splits across the entire portfolio based on historical shareholding.
   * If forceAll is true, even manually locked dividends will be recalculated.
   * Returns number of modified dividend transactions.
   */
  public recalculateAllDividendSplits(forceAll = false): number {
    let changedCount = 0;
    this.transactions.update((txs) => {
      const updated = this.applyDividendSplits(txs, forceAll);
      for (const orig of txs) {
        if (orig.type?.toUpperCase().trim() === 'DIVIDEND') {
          const now = updated.find((u) => u.id === orig.id);
          if (
            now &&
            (Math.abs(now.personACostBasis - orig.personACostBasis) > 0.005 ||
              Math.abs(now.personBCostBasis - orig.personBCostBasis) > 0.005)
          ) {
            changedCount++;
          }
        }
      }
      return updated;
    });

    if (changedCount > 0) {
      this.saveToStorage();
    }
    return changedCount;
  }

  public normalizeDateYMD(dStr?: string): string {
    if (!dStr) return '';
    const trimmed = dStr.trim();
    const ymd = trimmed.match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})/);
    if (ymd) {
      return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
    }
    const dmy = trimmed.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
    if (dmy) {
      return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
    }
    try {
      const dateObj = new Date(trimmed);
      if (!isNaN(dateObj.getTime())) {
        const year = dateObj.getFullYear();
        const month = String(dateObj.getMonth() + 1).padStart(2, '0');
        const day = String(dateObj.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
      }
    } catch (e) {}
    return trimmed.slice(0, 10).replace(/[./]/g, '-');
  }

  private getTransactionSignatureCandidates(tx: Transaction): string[] {
    // Robust date extractor to avoid timezone shifting
    const d = this.normalizeDateYMD(tx.date);

    const ticker = (tx.ticker || '').toUpperCase().trim();
    const type = (tx.type || '').toUpperCase().trim();
    const currency = (tx.currency || '').toUpperCase().trim();
    const source = (tx.source || '').toLowerCase().trim();

    const qtyNum = Number(tx.quantity || 0);
    const priceNum = Number(tx.price || 0);
    const amountNum = Number(tx.totalAmount || 0);

    const candidates: string[] = [];

    // Candidate 1: New format (4 decimals for qty/price, 2 decimals for amount)
    const qty1 = qtyNum.toFixed(4);
    const price1 = priceNum.toFixed(4);
    const amount1 = amountNum.toFixed(2);
    candidates.push(`${d}_${ticker}_${type}_${qty1}_${price1}_${amount1}_${currency}_${source}`);

    // Candidate 2: Legacy raw format (no decimal padding for qty/price, 2 decimals for amount)
    const qty2 = qtyNum.toString();
    const price2 = priceNum.toString();
    const amount2 = amountNum.toFixed(2);
    candidates.push(`${d}_${ticker}_${type}_${qty2}_${price2}_${amount2}_${currency}_${source}`);

    // Candidate 3: Legacy raw format with raw amount
    const amount3 = amountNum.toString();
    candidates.push(`${d}_${ticker}_${type}_${qty2}_${price2}_${amount3}_${currency}_${source}`);

    // Candidate 4: Try 4 decimals for qty/price but raw amount
    candidates.push(`${d}_${ticker}_${type}_${qty1}_${price1}_${amount3}_${currency}_${source}`);

    return candidates;
  }

  public getTransactionSignature(tx: Transaction): string {
    return this.getTransactionSignatureCandidates(tx)[0];
  }

  public getDeduplicationSignature(tx: Transaction): string {
    const d = tx.date ? tx.date.slice(0, 19) : '';
    const ticker = (tx.ticker || '').toUpperCase().trim();
    const type = (tx.type || '').toUpperCase().trim();
    const qty = Number(tx.quantity || 0).toFixed(6);
    const price = Number(tx.price || 0).toFixed(4);
    const amount = Number(tx.totalAmount || 0).toFixed(2);
    const currency = (tx.currency || '').toUpperCase().trim();
    return `${d}_${ticker}_${type}_${qty}_${price}_${amount}_${currency}`;
  }

  public deduplicateTransactionsList(txs: Transaction[]): Transaction[] {
    const seen = new Set<string>();
    const unique: Transaction[] = [];
    txs.forEach((tx) => {
      const sig = this.getDeduplicationSignature(tx);
      if (!seen.has(sig)) {
        unique.push(tx);
        seen.add(sig);
      }
    });
    return unique;
  }

  private cacheSplits(txs: Transaction[]) {
    try {
      const stored = localStorage.getItem('pt_splits_cache');
      const cache: Record<string, { personBShares: number; personBCostBasis: number; manualAllocation: boolean }> = stored ? JSON.parse(stored) : {};
      
      txs.forEach(tx => {
        if (tx.personBShares > 0 || tx.manualAllocation) {
          const sig = this.getTransactionSignature(tx);
          cache[sig] = {
            personBShares: tx.personBShares,
            personBCostBasis: tx.personBCostBasis,
            manualAllocation: tx.manualAllocation
          };
        }
      });
      
      localStorage.setItem('pt_splits_cache', JSON.stringify(cache));
    } catch (e) {
      console.error('Failed to cache splits', e);
    }
  }

  public getCachedSplitsForTransactions(txs: Transaction[]): Record<string, { personBShares: number; personBCostBasis: number; manualAllocation: boolean }> {
    const matches: Record<string, { personBShares: number; personBCostBasis: number; manualAllocation: boolean }> = {};
    try {
      const stored = localStorage.getItem('pt_splits_cache');
      if (!stored) return matches;
      
      const cache: Record<string, { personBShares: number; personBCostBasis: number; manualAllocation: boolean }> = JSON.parse(stored);
      txs.forEach(tx => {
        const sigs = this.getTransactionSignatureCandidates(tx);
        const matchedSig = sigs.find(s => cache[s] !== undefined);
        if (matchedSig && cache[matchedSig]) {
          matches[tx.id] = cache[matchedSig];
        }
      });
    } catch (e) {
      console.error('Failed to get cached splits', e);
    }
    return matches;
  }

  public deleteTransaction(id: string) {
    const tx = this.transactions().find(t => t.id === id);
    if (tx) {
      this.cacheSplits([tx]);
    }
    this.transactions.update((prev) => prev.filter((tx) => tx.id !== id));
    this.saveToStorage();
  }

  public clearAllData() {
    this.cacheSplits(this.transactions());
    this.transactions.set([]);
    this.tickerConfigs.set({});
    this.saveToStorage();
  }

  public invalidateHistoricalPrices(ticker: string) {
    const t = ticker.toUpperCase().trim();
    const hist = { ...this.historicalPrices() };
    if (hist[t]) {
      delete hist[t];
      this.historicalPrices.set(hist);
      localStorage.setItem('pt_historical_prices', JSON.stringify(hist));
    }
    this.lastDailyFetchMap.delete(t);
  }

  public updateTickerConfig(
    ticker: string, 
    currentPrice: number, 
    sector: string, 
    name: string = '', 
    priceCurrency?: string, 
    logoData?: string, 
    yahooSymbol?: string, 
    customSector?: string, 
    splitRatio?: number, 
    splitDate?: string,
    pe?: number
  ) {
    const cleanTicker = ticker.replace(/\..*$/, '').toUpperCase().trim();
    const finalSector = sector || 'Other';

    const prev = this.tickerConfigs();
    // Preserve existing priceCurrency if not explicitly provided
    const existingCurrency = prev[ticker.toUpperCase()]?.priceCurrency;
    const finalCurrency = priceCurrency || existingCurrency || this.getTickerCurrency(ticker);
    const existingLogo = prev[ticker.toUpperCase()]?.logoData;
    const finalLogo = logoData || existingLogo;
    const existingYahooSymbol = prev[ticker.toUpperCase()]?.yahooSymbol;
    const finalYahooSymbol = yahooSymbol !== undefined ? (yahooSymbol.trim() || undefined) : existingYahooSymbol;
    const existingCustomSector = prev[ticker.toUpperCase()]?.customSector;
    const finalCustomSector = customSector !== undefined ? customSector : existingCustomSector;
    const existingPe = prev[ticker.toUpperCase()]?.pe;
    const finalPe = pe !== undefined ? pe : existingPe;

    if (finalYahooSymbol !== existingYahooSymbol) {
      const pricesObj = { ...this.historicalPrices() };
      delete pricesObj[ticker.toUpperCase()];
      this.historicalPrices.set(pricesObj);
      localStorage.setItem('pt_historical_prices', JSON.stringify(pricesObj));
      this.failedTickers.delete(ticker.toUpperCase());
    }

    this.tickerConfigs.update((p) => {
      const existing = p[ticker.toUpperCase()];
      const updated = {
        ...p,
        [ticker.toUpperCase()]: {
          ticker: ticker.toUpperCase(),
          currentPrice: parseFloat(currentPrice as any) || 0,
          priceCurrency: finalCurrency,
          sector: finalSector,
          name: name || existing?.name || ticker,
          logoData: finalLogo,
          yahooSymbol: finalYahooSymbol,
          customSector: finalCustomSector,
          splitRatio: splitRatio !== undefined ? splitRatio : existing?.splitRatio,
          splitDate: splitDate !== undefined ? splitDate : existing?.splitDate,
          splits: existing?.splits,
          pe: finalPe,
          notFound: false,
          notFoundTime: undefined
        }
      };
      return updated;
    });
    this.saveToStorage();
  }

  public getTickerPe(ticker: string): number | null {
    const config = this.tickerConfigs()[ticker.toUpperCase()];
    if (config && typeof config.pe === 'number' && !isNaN(config.pe)) {
      return config.pe;
    }
    return null;
  }

  public markTickerNotFound(ticker: string) {
    const t = ticker.toUpperCase().trim();
    this.tickerConfigs.update((p) => {
      const prev = p[t];
      // If we already have a valid price for this ticker, NEVER overwrite it to 0 or mark it notFound!
      if (prev && prev.currentPrice > 0) {
        return p;
      }
      return {
        ...p,
        [t]: {
          ...(prev || { ticker: t, priceCurrency: 'USD', sector: 'Other', name: t }),
          currentPrice: prev?.currentPrice || 0,
          notFound: true,
          notFoundTime: Date.now()
        }
      };
    });
    this.saveToStorage();
  }



  // Mapping Templates
  public saveTemplate(template: MappingTemplate) {
    this.templates.update((prev) => {
      const filtered = prev.filter((t) => t.name !== template.name);
      return [...filtered, template];
    });
    this.saveToStorage();
  }

  public deleteTemplate(name: string) {
    this.templates.update((prev) => prev.filter((t) => t.name !== name));
    this.saveToStorage();
  }

  // Clean raw pasted data into lines and cells
  public parseRawText(text: string, delimiter: string = '\t'): string[][] {
    if (!text.trim()) return [];
    
    return text.split(/\r?\n/)
      .filter((line) => line.trim().length > 0)
      .map((line) => {
        const result: string[] = [];
        let current = '';
        let inQuotes = false;
        for (let i = 0; i < line.length; i++) {
          const char = line[i];
          if (char === '"') {
            inQuotes = !inQuotes;
          } else if (char === delimiter && !inQuotes) {
            result.push(current.trim().replace(/^["']|["']$/g, ''));
            current = '';
          } else {
            current += char;
          }
        }
        result.push(current.trim().replace(/^["']|["']$/g, ''));
        return result;
      });
  }

  public allTickers = computed(() => {
    const txs = this.activeTransactions();
    const tickers = new Set<string>();
    txs.forEach((t) => {
      if (t.ticker) tickers.add(t.ticker.toUpperCase().trim());
    });
    this.wishlist().forEach((t) => {
      if (t) tickers.add(t.toUpperCase().trim());
    });
    return Array.from(tickers);
  });

  public addToWishlist(ticker: string): void {
    const clean = ticker.toUpperCase().trim();
    if (!clean) return;
    const current = this.wishlist();
    if (!current.includes(clean)) {
      this.wishlist.set([...current, clean]);
      this.saveToStorage();
      this.fetchHistoricalPricesForTickers([clean], '1mo');
      this.loadMarketPricesApi(false, true);
    }
  }

  public removeFromWishlist(ticker: string): void {
    const clean = ticker.toUpperCase().trim();
    this.wishlist.set(this.wishlist().filter(t => t !== clean));
    this.saveToStorage();
  }

  public getExchangeRate(from: string, to: string, date?: string): number {
    const f = from.toUpperCase();
    const t = to.toUpperCase();
    if (f === t) return 1.0;
    
    const rates = this.exchangeRates();

    const getHistoricalRateVal = (base: string, quote: string, dateVal: string): number | null => {
      const formattedDate = dateVal.slice(0, 10);
      const symbol = `${base}${quote}=X`;
      const history = this.historicalPrices()[symbol];
      if (history) {
        const availableDates = Object.keys(history).sort();
        let matchedDate = '';
        for (let i = availableDates.length - 1; i >= 0; i--) {
          if (availableDates[i] <= formattedDate) {
            matchedDate = availableDates[i];
            break;
          }
        }
        if (matchedDate && history[matchedDate] > 0) {
          return history[matchedDate];
        }
      }
      return null;
    };

    const getRateVal = (base: string, quote: string): number | null => {
      if (date) {
        const histDirect = getHistoricalRateVal(base, quote, date);
        if (histDirect !== null) return histDirect;
        const histInverse = getHistoricalRateVal(quote, base, date);
        if (histInverse !== null && histInverse > 0) return 1.0 / histInverse;
      }

      const keys = [
        `${base}/${quote}`,
        `${base}${quote}`,
        `${base}${quote}=X`
      ];
      for (const key of keys) {
        if (rates[key] !== undefined && rates[key] > 0) {
          return rates[key];
        }
      }
      return null;
    };

    const getCurrencyToUsdRate = (curr: string): number => {
      const direct = getRateVal(curr, 'USD');
      if (direct !== null) return direct;
      
      const inverse = getRateVal('USD', curr);
      if (inverse !== null && inverse > 0) return 1.0 / inverse;

      if (curr === 'EUR') return 1.14;
      if (curr === 'GBP') return 1.28;
      return 1.0;
    };

    if (t === 'USD') {
      return getCurrencyToUsdRate(f);
    }

    if (f === 'USD') {
      return 1.0 / getCurrencyToUsdRate(t);
    }

    return getCurrencyToUsdRate(f) * (1.0 / getCurrencyToUsdRate(t));
  }

  public getYearlyAverageExchangeRate(from: string, to: string, year: number): number {
    const f = from.toUpperCase();
    const t = to.toUpperCase();
    if (f === t) return 1.0;

    const getHistoricalRatesForYear = (base: string, quote: string, yr: number): number[] => {
      const symbol = `${base}${quote}=X`;
      const history = this.historicalPrices()[symbol];
      if (history) {
        const rates: number[] = [];
        const prefix = `${yr}-`;
        Object.entries(history).forEach(([dateStr, val]) => {
          if (dateStr.startsWith(prefix) && val > 0) {
            rates.push(val);
          }
        });
        return rates;
      }
      return [];
    };

    const getAverageRateVal = (base: string, quote: string, yr: number): number | null => {
      const directRates = getHistoricalRatesForYear(base, quote, yr);
      if (directRates.length > 0) {
        const sum = directRates.reduce((acc, v) => acc + v, 0);
        return sum / directRates.length;
      }
      const inverseRates = getHistoricalRatesForYear(quote, base, yr);
      if (inverseRates.length > 0) {
        const sum = inverseRates.reduce((acc, v) => acc + v, 0);
        return 1.0 / (sum / inverseRates.length);
      }
      return null;
    };

    const getCurrencyToUsdYearlyAvg = (curr: string, yr: number): number => {
      const direct = getAverageRateVal(curr, 'USD', yr);
      if (direct !== null) return direct;
      const inverse = getAverageRateVal('USD', curr, yr);
      if (inverse !== null && inverse > 0) return 1.0 / inverse;
      
      // Fallback to live rate if no history is loaded for that year
      return this.getExchangeRate(curr, 'USD');
    };

    if (t === 'USD') {
      return getCurrencyToUsdYearlyAvg(f, year);
    }
    if (f === 'USD') {
      return 1.0 / getCurrencyToUsdYearlyAvg(t, year);
    }
    return getCurrencyToUsdYearlyAvg(f, year) * (1.0 / getCurrencyToUsdYearlyAvg(t, year));
  }

  public getAverageCost(ticker: string): number {
    const sA = this.portfolioA();
    const posA = sA.positions.find(p => p.ticker.toUpperCase() === ticker.toUpperCase());
    const sB = this.portfolioB();
    const posB = sB.positions.find(p => p.ticker.toUpperCase() === ticker.toUpperCase());
    
    const sharesA = posA?.totalShares || 0;
    const sharesB = posB?.totalShares || 0;
    const costA = (posA?.totalShares || 0) * (posA?.averageCost || 0);
    const costB = (posB?.totalShares || 0) * (posB?.averageCost || 0);
    
    const totalShares = sharesA + sharesB;
    return totalShares > 0 ? (costA + costB) / totalShares : 0;
  }

  // Portfolio calculations for Person A and Person B
  public portfolioA = computed(() => this.calculatePortfolioForOwner('A'));
  public portfolioB = computed(() => this.calculatePortfolioForOwner('B'));

  // Calculate portfolio details
  public calculatePortfolioForOwner(owner: 'A' | 'B', customTxs?: Transaction[]): PersonPortfolioSummary {
    const rawTxs = customTxs || this.activeTransactions();
    const from = this.dateFrom();
    const to = this.dateTo();
    // Read exchangeRates to register it as a reactive dependency —
    // ensures recompute whenever rates or prices are updated in Settings
    this.exchangeRates();
    const meta = this.tickerConfigs();
    
    // Sort transactions chronologically (oldest first). Filter out transactions AFTER 'to' because they happen in the future relative to the selected range.
    // BUT keep transactions BEFORE 'from' because they establish cost basis!
    const txs = [...rawTxs]
      .filter(tx => !tx.date || !to || tx.date.slice(0, 10) <= to)
      .filter(tx => !this.disabledSources().includes(tx.source || ''))
      .sort((a, b) => {
        const diff = new Date(a.date).getTime() - new Date(b.date).getTime();
        if (diff !== 0) return diff;
        
        const typeOrder = { 'BUY': 1, 'SELL': 2, 'DIVIDEND': 3 } as any;
        const orderA = typeOrder[a.type.toUpperCase()] || 9;
        const orderB = typeOrder[b.type.toUpperCase()] || 9;
        return orderA - orderB;
      });
    
    const positionsMap = new Map<string, {
      shares: number;
      totalCost: number; // in USD
      realizedProfit: number; // in USD
      realizedCost: number; // in USD
      dividends: number; // in USD
      currency: string;
      rateToUsd: number;
    }>();

    // FIFO lot tracking: per-ticker array of {shares, costPerShare}
    const fifoLots = new Map<string, { shares: number; costPerShare: number }[]>();
    const useFifo = this.costBasisMethod() === 'fifo';

    let totalFees = 0;

    for (const tx of txs) {
      const ticker = tx.ticker.toUpperCase().trim();
      const isStock = ticker.length > 0;
      if (!isStock) continue;

      const cfg = meta[ticker];
      const rawSharesAllocated = owner === 'A' ? tx.personAShares : tx.personBShares;
      let sharesAllocated = rawSharesAllocated;
      const costAllocated = owner === 'A' ? tx.personACostBasis : tx.personBCostBasis;
      const rawTotalShares = tx.quantity || 0;
      let totalShares = rawTotalShares;

      // Apply stock splits
      if (cfg && (cfg.splits?.length || (cfg.splitRatio && cfg.splitRatio > 0 && cfg.splitRatio !== 1))) {
        const effectiveSplits: { date?: string; ratio: number }[] = [];
        if (cfg.splits && cfg.splits.length > 0) {
          effectiveSplits.push(...cfg.splits);
        }
        if (cfg.splitRatio && cfg.splitRatio > 0 && cfg.splitRatio !== 1) {
          if (!effectiveSplits.some(s => s.ratio === cfg.splitRatio && (!cfg.splitDate || s.date === cfg.splitDate))) {
            effectiveSplits.push({ date: cfg.splitDate, ratio: cfg.splitRatio });
          }
        }
        for (const sp of effectiveSplits) {
          if (!sp.ratio || sp.ratio <= 0 || sp.ratio === 1) continue;
          let applies = false;
          if (!sp.date) {
            applies = true;
          } else {
            const spYmd = this.normalizeDateYMD(sp.date);
            const txYmd = this.normalizeDateYMD(tx.date);
            applies = !txYmd || !spYmd || txYmd <= spYmd;
          }
          if (applies) {
            sharesAllocated *= sp.ratio;
            totalShares *= sp.ratio;
          }
        }
      }
      
      // FX Rate translates Tx currency to Base (USD): Base = Tx * rateToUsd
      const rateToUsd = tx.currency.toUpperCase() === 'USD'
        ? 1.0
        : (tx.fxRate && tx.fxRate !== 1.0 ? tx.fxRate : this.getExchangeRate(tx.currency, 'USD', tx.date));

      const ownerFraction = totalShares > 0 ? (sharesAllocated / totalShares) : 0;
      const txFees = (tx.fees || 0) * ownerFraction;

      // Cost basis without considering transaction fees
      let pureCostAllocated = costAllocated;
      if (tx.price && tx.price > 0 && rawSharesAllocated > 0) {
        pureCostAllocated = rawSharesAllocated * tx.price;
      } else if (txFees > 0 && costAllocated > txFees) {
        pureCostAllocated = costAllocated - txFees;
      }

      const baseCost = pureCostAllocated * rateToUsd;
      
      const txDateStr = tx.date ? tx.date.slice(0, 10) : '';
      const inDateRange = !from || txDateStr >= from;

      if (inDateRange) {
        totalFees += (tx.fees || 0) * rateToUsd * ownerFraction;
      }

      if (!positionsMap.has(ticker)) {
        positionsMap.set(ticker, { 
          shares: 0, 
          totalCost: 0, 
          realizedProfit: 0, 
          realizedCost: 0,
          dividends: 0, 
          currency: tx.currency || 'USD',
          rateToUsd: rateToUsd
        });
      }
      if (!fifoLots.has(ticker)) {
        fifoLots.set(ticker, []);
      }
      const pos = positionsMap.get(ticker)!;
      const lots = fifoLots.get(ticker)!;
      pos.rateToUsd = rateToUsd;

      if (tx.type.toUpperCase() === 'BUY') {
        if (sharesAllocated > 0) {
          pos.shares += sharesAllocated;
          pos.totalCost += baseCost;
          if (useFifo) {
            lots.push({ shares: sharesAllocated, costPerShare: baseCost / sharesAllocated });
          }
        }
      } else if (tx.type.toUpperCase() === 'SELL') {
        if (sharesAllocated > 0) {
          let costOfSharesSold = 0;

          if (useFifo) {
            // FIFO: consume oldest lots first
            let remaining = sharesAllocated;
            while (remaining > 0 && lots.length > 0) {
              const lot = lots[0];
              const take = Math.min(remaining, lot.shares);
              costOfSharesSold += take * lot.costPerShare;
              lot.shares -= take;
              remaining -= take;
              if (lot.shares <= 0.000001) {
                lots.shift();
              }
            }
          } else {
            // Average cost method
            const avgCostBeforeSell = pos.shares > 0 ? (pos.totalCost / pos.shares) : 0;
            costOfSharesSold = sharesAllocated * avgCostBeforeSell;
          }
          
          pos.shares = Math.max(0, pos.shares - sharesAllocated);
          pos.totalCost = Math.max(0, pos.totalCost - costOfSharesSold);

          const sellRevenueBase = baseCost;
          const txRealizedProfit = sellRevenueBase - costOfSharesSold;

          if (inDateRange) {
            pos.realizedProfit += txRealizedProfit;
            pos.realizedCost += costOfSharesSold;
          }
        }
      } else if (tx.type.toUpperCase() === 'DIVIDEND') {
        if (inDateRange) {
          pos.dividends += baseCost;
        }
      }
    }

    const positions: PortfolioPosition[] = [];
    let totalValue = 0;
    let totalCostBasis = 0;
    let totalUnrealized = 0;
    let totalRealized = 0;
    let totalDividends = 0;

    positionsMap.forEach((pos, ticker) => {
      if (pos.shares === 0 && pos.realizedProfit === 0 && pos.dividends === 0) return;

      // Look up this ticker's saved price/sector/name — or use empty defaults.
      // All fields are set dynamically: prices come from Yahoo or manual entry in Settings.
      const priceData = meta[ticker] || {
        ticker,
        currentPrice: 0,
        priceCurrency: '',
        sector: 'Other',
        name: ticker,
      };

      const averageCost = pos.shares > 0 ? pos.totalCost / pos.shares : 0; // in USD

      // Determine which currency priceData.currentPrice is denominated in.
      // Priority: (1) saved priceCurrency from Yahoo refresh, (2) ledger-derived from fxRate.
      let storedPriceCurrency = priceData.priceCurrency;
      if (!storedPriceCurrency) {
        const tickerTxs = txs.filter(t => t.ticker.toUpperCase() === ticker);
        const allSameCurrency = tickerTxs.every(t =>
          !t.fxRate || t.fxRate === 1.0 || t.currency.toUpperCase() === 'USD'
        );
        storedPriceCurrency = allSameCurrency ? pos.currency : 'USD';
      }
      const liveRateToUsd = this.getExchangeRate(storedPriceCurrency, 'USD', to);

      let currentPriceNative = priceData.currentPrice || 0;
      if (to && this.isPastPeriodActive()) {
        const history = this.historicalPrices()[ticker];
        if (history) {
          const availableDates = Object.keys(history).sort();
          let matchedDate = '';
          for (let i = availableDates.length - 1; i >= 0; i--) {
            if (availableDates[i] <= to) {
              matchedDate = availableDates[i];
              break;
            }
          }
          if (matchedDate) {
            currentPriceNative = history[matchedDate];
          }
        }
      }

      const currentPriceUsd = currentPriceNative > 0
        ? currentPriceNative * liveRateToUsd
        : (pos.shares > 0 ? averageCost : 0);
      
      const currentValue = pos.shares * currentPriceUsd; // in USD
      const unrealizedProfit = pos.shares > 0 ? currentValue - pos.totalCost : 0; // in USD
      const totalReturn = unrealizedProfit + pos.realizedProfit + pos.dividends; // in USD

      const resolvedName = this.getTickerName(ticker, priceData.name);
      const resolvedSector = this.getTickerSector(ticker, priceData.sector);

      const unrealizedReturnPct = pos.totalCost > 0 ? (unrealizedProfit / pos.totalCost) * 100 : 0;
      const realizedReturnPct = pos.realizedCost > 0 ? (pos.realizedProfit / pos.realizedCost) * 100 : 0;
      const totalReturnPct = (pos.totalCost + pos.realizedCost) > 0 ? (totalReturn / (pos.totalCost + pos.realizedCost)) * 100 : 0;

      positions.push({
        ticker,
        name: resolvedName,
        sector: resolvedSector,
        currency: pos.currency,
        totalShares: parseFloat(pos.shares.toFixed(6)),
        averageCost: parseFloat(averageCost.toFixed(4)),
        totalCost: parseFloat((pos.shares * averageCost).toFixed(2)),
        currentPrice: parseFloat(currentPriceUsd.toFixed(4)),
        currentValue: parseFloat(currentValue.toFixed(2)),
        unrealizedProfit: parseFloat(unrealizedProfit.toFixed(2)),
        realizedProfit: parseFloat(pos.realizedProfit.toFixed(2)),
        dividends: parseFloat(pos.dividends.toFixed(2)),
        totalReturn: parseFloat(totalReturn.toFixed(2)),
        unrealizedReturnPct: parseFloat(unrealizedReturnPct.toFixed(2)),
        realizedReturnPct: parseFloat(realizedReturnPct.toFixed(2)),
        totalReturnPct: parseFloat(totalReturnPct.toFixed(2)),
        realizedCost: parseFloat(pos.realizedCost.toFixed(2)),
      });

      totalValue += currentValue;
      totalCostBasis += pos.shares * averageCost;
      totalUnrealized += unrealizedProfit;
      totalRealized += pos.realizedProfit;
      totalDividends += pos.dividends;
    });

    const activePositions = positions.filter(p => p.totalShares > 0.0001);
    activePositions.sort((a, b) => b.currentValue - a.currentValue);

    const totalReturn = !this.isPastPeriodActive()
      ? totalUnrealized + totalRealized + totalDividends
      : totalRealized + totalDividends;

    return {
      ownerName: owner === 'A' ? this.personAName() : this.personBName(),
      positions: activePositions,
      totalValue: parseFloat(totalValue.toFixed(2)),
      totalCostBasis: parseFloat(totalCostBasis.toFixed(2)),
      totalUnrealized: parseFloat(totalUnrealized.toFixed(2)),
      totalRealized: parseFloat(totalRealized.toFixed(2)),
      totalDividends: parseFloat(totalDividends.toFixed(2)),
      totalReturn: parseFloat(totalReturn.toFixed(2)),
      totalFees: parseFloat(totalFees.toFixed(2)),
    };
  }

  private loadMockData() {
    this.persons.set(['Person 1']);



    this.tickerConfigs.set({
      'SOFI': { ticker: 'SOFI', currentPrice: 18.38, priceCurrency: 'USD', sector: 'Financials', name: 'SoFi Technologies, Inc.' },
      'AAPL': { ticker: 'AAPL', currentPrice: 245.50, priceCurrency: 'USD', sector: 'Technology', name: 'Apple Inc.' },
      'TSLA': { ticker: 'TSLA', currentPrice: 220.15, priceCurrency: 'USD', sector: 'Consumer Cyclical', name: 'Tesla, Inc.' },
      'MSFT': { ticker: 'MSFT', currentPrice: 415.60, priceCurrency: 'USD', sector: 'Technology', name: 'Microsoft Corporation' },
      'NVDA': { ticker: 'NVDA', currentPrice: 125.80, priceCurrency: 'USD', sector: 'Technology', name: 'NVIDIA Corporation' },
    });

    const mockTxs: Transaction[] = [
      {
        id: 'tx-2',
        date: '2026-01-10T14:30:00Z',
        ticker: 'AAPL',
        type: 'BUY',
        quantity: 20,
        price: 220.00,
        totalAmount: 4400,
        currency: 'USD',
        fxRate: 1,
        source: 'Demo Broker 1',
        personBShares: 8,
        personBCostBasis: 1760,
        personAShares: 12,
        personACostBasis: 2640,
        manualAllocation: false,
      },
      {
        id: 'tx-3',
        date: '2026-01-15T15:00:00Z',
        ticker: 'SOFI',
        type: 'BUY',
        quantity: 125,
        price: 15.00,
        totalAmount: 1875,
        currency: 'USD',
        fxRate: 1,
        source: 'Demo Broker 1',
        personBShares: 30,
        personBCostBasis: 450,
        personAShares: 95,
        personACostBasis: 1425,
        manualAllocation: true,
      },
      {
        id: 'tx-4',
        date: '2026-02-01T10:15:00Z',
        ticker: 'TSLA',
        type: 'BUY',
        quantity: 15,
        price: 200.00,
        totalAmount: 3000,
        currency: 'USD',
        fxRate: 1,
        source: 'Demo Broker 2',
        personBShares: 7.5,
        personBCostBasis: 1500,
        personAShares: 7.5,
        personACostBasis: 1500,
        manualAllocation: false,
      },
      {
        id: 'tx-5',
        date: '2026-02-12T16:00:00Z',
        ticker: 'MSFT',
        type: 'BUY',
        quantity: 10,
        price: 400.00,
        totalAmount: 4000,
        currency: 'USD',
        fxRate: 1,
        source: 'Demo Broker 1',
        personBShares: 0,
        personBCostBasis: 0,
        personAShares: 10,
        personACostBasis: 4000,
        manualAllocation: false,
      },
      {
        id: 'tx-6',
        date: '2026-02-20T15:30:00Z',
        ticker: 'NVDA',
        type: 'BUY',
        quantity: 40,
        price: 110.00,
        totalAmount: 4400,
        currency: 'USD',
        fxRate: 1,
        source: 'Demo Broker 2',
        personBShares: 40,
        personBCostBasis: 4400,
        personAShares: 0,
        personACostBasis: 0,
        manualAllocation: false,
      },
      {
        id: 'tx-7',
        date: '2026-03-01T08:00:00Z',
        ticker: 'AAPL',
        type: 'DIVIDEND',
        quantity: 0,
        price: 0.25,
        totalAmount: 5.00,
        currency: 'USD',
        fxRate: 1,
        source: 'Demo Broker 1',
        personBShares: 0,
        personBCostBasis: 2.00,
        personAShares: 0,
        personACostBasis: 3.00,
        manualAllocation: false,
      },
      {
        id: 'tx-8',
        date: '2026-03-10T14:00:00Z',
        ticker: 'TSLA',
        type: 'SELL',
        quantity: 5,
        price: 230.00,
        totalAmount: 1150,
        currency: 'USD',
        fxRate: 1,
        source: 'Demo Broker 2',
        personBShares: 2.5,
        personBCostBasis: 575,
        personAShares: 2.5,
        personACostBasis: 575,
        manualAllocation: false,
      }
    ];

    this.transactions.set(mockTxs);
    this.saveToStorage();
  }

  // UI Dialog & Toast State
  public toasts = signal<{ id: string; message: string; type: 'success' | 'error' | 'info' }[]>([]);
  public confirmModal = signal<{
    title: string;
    message: string;
    resolve: (value: boolean) => void;
  } | null>(null);
  
  public alertModal = signal<{
    title: string;
    message: string;
    resolve: () => void;
  } | null>(null);

  public searchSymbolModal = signal<{
    ticker: string;
    results: { symbol: string; name: string; exchange: string; quoteType: string; price?: number | null; currency?: string }[];
    resolve: (symbol: string | null) => void;
  } | null>(null);

  public dismissToast(id: string) {
    this.toasts.update((prev) => prev.filter((t) => t.id !== id));
  }

  public showToast(message: string, type: 'success' | 'error' | 'info' = 'success', duration = 3500) {
    if (!message) return;
    // Deduplicate if same message already visible
    const current = this.toasts();
    if (current.some(t => t.message === message)) return;

    const id = 'toast-' + Math.random().toString(36).substring(2, 9);
    // Limit to max 3 toasts on screen at once
    this.toasts.update((prev) => [...prev.slice(-2), { id, message, type }]);
    setTimeout(() => {
      this.dismissToast(id);
    }, duration);
  }

  public showConfirm(title: string, message: string): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      this.confirmModal.set({
        title,
        message,
        resolve,
      });
    });
  }

  public showAlert(title: string, message: string): Promise<void> {
    return new Promise<void>((resolve) => {
      this.alertModal.set({
        title,
        message,
        resolve: () => {
          this.alertModal.set(null);
          resolve();
        }
      });
    });
  }

  public async selectYahooSymbol(ticker: string): Promise<string | null> {
    const cleanTicker = ticker.toUpperCase().trim();
    const searchTarget = `https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(cleanTicker)}`;
    try {
      const searchResponse = await this.fetchWithProxy(searchTarget, true);
      if (!searchResponse.ok) {
        this.showToast('Could not fetch search results from Yahoo.', 'error');
        return null;
      }
      const searchData = await searchResponse.json();
      const results = searchData?.quotes || [];
      
      if (results.length === 0) {
        this.showToast(`No Yahoo symbols found for "${ticker}"`, 'info');
        return null;
      }

      // Fetch prices and currencies with concurrency limit for the top search results to help the user choose
      const topQuotes = results.slice(0, 8);
      const symbols = topQuotes.map((q: any) => q.symbol).filter(Boolean);
      const priceResults = await this.runConcurrent(
        symbols,
        async (sym: string) => {
          try {
            const target = `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1d&interval=1d`;
            const resp = await this.fetchWithProxy(target, true);
            if (resp.ok) {
              const d = await resp.json();
              const meta = d?.chart?.result?.[0]?.meta;
              if (meta) {
                let price = parseFloat(meta.regularMarketPrice);
                if (price === null || isNaN(price) || price <= 0) {
                  price = parseFloat(meta.chartPreviousClose);
                }
                return {
                  symbol: sym,
                  price: !isNaN(price) && price > 0 ? price : null,
                  currency: (meta.currency || 'USD').toUpperCase()
                };
              }
            }
          } catch (e) {
            // ignore error
          }
          return { symbol: sym, price: null, currency: 'USD' };
        },
        3,
        50
      );

      const priceMap = new Map<string, { price: number | null; currency: string }>();
      priceResults.forEach((r: any) => {
        if (r) priceMap.set(r.symbol, { price: r.price, currency: r.currency });
      });

      return new Promise<string | null>((resolve) => {
        this.searchSymbolModal.set({
          ticker,
          results: topQuotes.map((q: any) => {
            const pInfo = priceMap.get(q.symbol) || { price: null, currency: 'USD' };
            return {
              symbol: q.symbol,
              name: q.longname || q.shortname || ticker,
              exchange: q.exchange,
              quoteType: q.quoteType || 'EQUITY',
              price: pInfo.price,
              currency: pInfo.currency
            };
          }),
          resolve: (val) => {
            this.searchSymbolModal.set(null);
            resolve(val);
          }
        });
      });
    } catch (e) {
      this.showToast('Could not fetch search results from Yahoo.', 'error');
      return null;
    }
  }

  public failedLogos = signal<Set<string>>((() => {
    try {
      const saved = localStorage.getItem('pt_failed_logos');
      return saved ? new Set(JSON.parse(saved)) : new Set();
    } catch {
      return new Set();
    }
  })());

  public onLogoError(ticker: string) {
    if (!ticker) return;
    const clean = ticker.split('.')[0].toUpperCase().trim();
    this.failedLogos.update((prev) => {
      const next = new Set(prev);
      next.add(clean);
      try {
        localStorage.setItem('pt_failed_logos', JSON.stringify(Array.from(next)));
      } catch {}
      return next;
    });
  }

  public shouldShowPlaceholder(ticker: string): boolean {
    if (!ticker) return true;
    const clean = ticker.split('.')[0].toUpperCase().trim();
    return this.failedLogos().has(clean);
  }

  public getTickerColor(ticker: string): string {
    if (!ticker) return 'linear-gradient(135deg, #4f46e5, #06b6d4)';
    const clean = ticker.split('.')[0].toUpperCase().trim();
    let hash = 0;
    for (let i = 0; i < clean.length; i++) {
      hash = clean.charCodeAt(i) + ((hash << 5) - hash);
    }
    const colors = [
      'linear-gradient(135deg, #3b82f6, #1d4ed8)', // Blue
      'linear-gradient(135deg, #10b981, #047857)', // Green
      'linear-gradient(135deg, #ec4899, #be185d)', // Pink
      'linear-gradient(135deg, #f59e0b, #b45309)', // Amber
      'linear-gradient(135deg, #8b5cf6, #5b21b6)', // Purple
      'linear-gradient(135deg, #ef4444, #b91c1c)', // Red
      'linear-gradient(135deg, #06b6d4, #0891b2)', // Cyan
      'linear-gradient(135deg, #6366f1, #4338ca)', // Indigo
    ];
    const index = Math.abs(hash) % colors.length;
    return colors[index];
  }

  public hasLogo(ticker: string): boolean {
    if (!ticker) return false;
    const base = ticker.split('.')[0].toUpperCase().trim();
    return base.length > 0 && base !== 'CASH' && base !== 'DEPOSIT' && base !== 'WITHDRAWAL';
  }

  public getTickerCurrency(ticker: string): string {
    if (!ticker) return 'USD';
    const clean = ticker.replace(/\..*$/, '').toUpperCase().trim();
    if (this.tickerConfigs()[clean]?.priceCurrency) {
      return this.tickerConfigs()[clean].priceCurrency.toUpperCase();
    }
    const tx = this.activeTransactions().find(t => t.ticker === clean);
    return tx ? tx.currency : 'USD';
  }

  public async runConcurrent<T, R>(
    items: T[], 
    fn: (item: T) => Promise<R>, 
    concurrency = 4, 
    delayBetweenMs = 60,
    shouldAbort?: () => boolean
  ): Promise<R[]> {
    const results: R[] = [];
    for (let i = 0; i < items.length; i += concurrency) {
      if (shouldAbort && shouldAbort()) break;
      const chunk = items.slice(i, i + concurrency);
      const chunkResults = await Promise.all(chunk.map(fn));
      results.push(...chunkResults);
      if (shouldAbort && shouldAbort()) break;
      if (i + concurrency < items.length && delayBetweenMs > 0) {
        await new Promise(resolve => setTimeout(resolve, delayBetweenMs));
      }
    }
    return results;
  }

  // Query a free API to update current stock prices
  public async loadMarketPricesApi(force: boolean = false, silent: boolean = false): Promise<number> {
    if (this.isFetchingPrices) {
      return 0;
    }
    this.isFetchingPrices = true;

    if (force) {
      this.failedTickers.clear();
      this.lastFetchTimeMap.clear();
    }

    const tickers = this.allTickers();
    if (tickers.length === 0) {
      if (!silent) this.showToast('No tickers in transactions to fetch prices for.', 'info');
      return 0;
    }

    if (!silent) this.showToast('Fetching real-time market rates...', 'info');

    try {
      let updatedCount = 0;
      const meta = this.tickerConfigs();

      // Set up symbol mapping for bulk fetch
      const symbolMap = new Map<string, string>(); // resolvedSymbol -> originalTicker
      const symbolsToFetch: string[] = [];

      tickers.forEach(ticker => {
        const cleanTicker = ticker.toUpperCase().trim();
        const config = meta[cleanTicker];
        if (!force && config && config.notFound) {
          const isFresh = !config.notFoundTime || (Date.now() - config.notFoundTime < 7 * 24 * 60 * 60 * 1000);
          if (isFresh) return; // Skip invalid tickers for 7 days
        }
        let resolvedSymbol = cleanTicker;
        if (config && config.yahooSymbol) {
          const symbolOverride = config.yahooSymbol.toUpperCase().trim();
          if (symbolOverride.startsWith('.')) {
            resolvedSymbol = cleanTicker + symbolOverride;
          } else if (!symbolOverride.includes('.') && symbolOverride.length <= 4 && symbolOverride !== cleanTicker) {
            resolvedSymbol = cleanTicker + '.' + symbolOverride;
          } else {
            resolvedSymbol = symbolOverride;
          }
        }
        symbolMap.set(resolvedSymbol, cleanTicker);
        symbolsToFetch.push(resolvedSymbol);
      });

      // Fetch prices via v8 chart API per symbol (v7 quote requires crumb auth)
      const bulkUpdatedSet = new Set<string>();
      let consecutiveErrors = 0;
      let circuitBreakerTripped = false;

      // 0. Bulk batch fetch via Google Apps Script Proxy (chunked for resilience & speed)
      const proxyUrl = this.marketProxyUrl().trim();
      if (proxyUrl && symbolsToFetch.length > 0) {
        const chunkSize = 16;
        const chunks: string[][] = [];
        for (let i = 0; i < symbolsToFetch.length; i += chunkSize) {
          chunks.push(symbolsToFetch.slice(i, i + chunkSize));
        }

        const fetchChunk = async (chunk: string[]): Promise<any> => {
          const sep = proxyUrl.includes('?') ? '&' : '?';
          const bulkReqUrl = `${proxyUrl}${sep}tickers=${encodeURIComponent(chunk.join(','))}`;
          try {
            const resp = await fetch(bulkReqUrl, { signal: this.createAbortTimeout(30000) });
            if (resp.ok) {
              return await resp.json();
            }
          } catch (e) {
            // Retry once on timeout or cold start
            try {
              const resp2 = await fetch(bulkReqUrl, { signal: this.createAbortTimeout(25000) });
              if (resp2.ok) {
                return await resp2.json();
              }
            } catch (retryErr) {
              console.warn('Google market proxy bulk fetch retry failed for chunk:', chunk, retryErr);
            }
          }
          return null;
        };

        const chunkResults = await Promise.all(chunks.map(chunk => fetchChunk(chunk)));
        chunkResults.forEach(data => {
          if (data && typeof data === 'object') {
            symbolsToFetch.forEach(sym => {
              const item = data[sym] || data[sym.toUpperCase()];
              if (!item) return;
              const originalTicker = symbolMap.get(sym) || sym;
              let activePrice = item?.price;
              if (item?.postMarketPrice && typeof item.postMarketPrice === 'number' && item.postMarketPrice > 0) {
                activePrice = item.postMarketPrice;
              } else if (item?.preMarketPrice && typeof item.preMarketPrice === 'number' && item.preMarketPrice > 0) {
                activePrice = item.preMarketPrice;
              }
              const peVal = typeof item?.pe === 'number' ? item.pe : (typeof item?.trailingPE === 'number' ? item.trailingPE : (typeof item?.peRatio === 'number' ? item.peRatio : (typeof item?.trailingPe === 'number' ? item.trailingPe : undefined)));
              if (typeof activePrice === 'number' && activePrice > 0) {
                const current = meta[originalTicker] || {};
                this.updateTickerConfig(
                  originalTicker,
                  activePrice,
                  current.sector || item.sector || 'Other',
                  item.name || current.name || originalTicker,
                  item.currency || current.priceCurrency || 'USD',
                  current.logoData,
                  current.yahooSymbol,
                  current.customSector,
                  undefined,
                  undefined,
                  peVal
                );
                updatedCount++;
              }
            });
          }
        });
      }

      if (updatedCount === 0 && !silent) {
        this.showToast('Could not reach market data API right now. Keeping existing prices.', 'info');
        return 0;
      }

      // Save successful refresh timestamp
      localStorage.setItem('pt_last_refresh_time', Date.now().toString());
      if (!silent) this.showToast(`Successfully fetched real-time prices for ${updatedCount} tickers!`, 'success');
      return updatedCount;

    } catch (err) {
      console.warn('Real-time fetch failed:', err);
      if (!silent) {
        this.showToast('Market prices refresh postponed (network/rate limit). Keeping saved prices.', 'info');
      }
      return 0;
    } finally {
      this.isFetchingPrices = false;
    }
  }

  public getExchangeRatePairs(): string[] {
    const currencies = Array.from(new Set(['USD', 'EUR', ...this.visibleCurrencies()]));
    const pairs: string[] = [];
    currencies.forEach(c => {
      if (c !== 'USD') {
        pairs.push(`${c}/USD`);
        pairs.push(`USD/${c}`);
      }
    });
    if (currencies.includes('GBP')) {
      pairs.push('EUR/GBP');
      pairs.push('GBP/EUR');
    }
    return pairs;
  }

  public getYearRange(offset: number): { from: string; to: string } {
    const now = new Date();
    if (this.yearBasis() === 'calendar') {
      const targetYear = now.getFullYear() + offset;
      return {
        from: `${targetYear}-01-01`,
        to: `${targetYear}-12-31`
      };
    } else {
      const m = this.financialYearStartMonth();
      const d = this.financialYearStartDay();
      
      const startOfThisYear = new Date(now.getFullYear(), m - 1, d);
      let currentFYStartYear = now.getFullYear();
      if (now < startOfThisYear) {
        currentFYStartYear -= 1;
      }
      
      const targetFYStartYear = currentFYStartYear + offset;
      const start = new Date(targetFYStartYear, m - 1, d);
      const end = new Date(targetFYStartYear + 1, m - 1, d - 1);
      
      const pad = (n: number) => String(n).padStart(2, '0');
      return {
        from: `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`,
        to: `${end.getFullYear()}-${pad(end.getMonth() + 1)}-${pad(end.getDate())}`
      };
    }
  }

  public applyDefaultYearRange() {
    const range = this.getYearRange(0);
    this.dateFrom.set(range.from);
    this.dateTo.set(range.to);
    this.saveToStorage();
  }

  public setYearBasis(basis: 'calendar' | 'financial') {
    this.yearBasis.set(basis);
    this.applyDefaultYearRange();
  }

  public setFinancialYearStartMonth(month: number) {
    this.financialYearStartMonth.set(month);
    if (this.yearBasis() === 'financial') {
      this.applyDefaultYearRange();
    } else {
      this.saveToStorage();
    }
  }

  public setFinancialYearStartDay(day: number) {
    this.financialYearStartDay.set(day);
    if (this.yearBasis() === 'financial') {
      this.applyDefaultYearRange();
    } else {
      this.saveToStorage();
    }
  }

  public async loadExchangeRatesApi(force: boolean = false, silent: boolean = false): Promise<number> {
    const pairs = this.getExchangeRatePairs();
    if (pairs.length === 0) return 0;

    // Cache FX rates for 5 minutes
    const lastTimeStr = localStorage.getItem('pt_last_rates_refresh_time');
    const now = Date.now();
    const FIVE_MINUTES_MS = 5 * 60 * 1000;
    const hasAllPairs = pairs.every(p => this.exchangeRates()[p] !== undefined);
    if (!force && lastTimeStr && hasAllPairs) {
      const lastTime = parseInt(lastTimeStr, 10);
      if (now - lastTime < FIVE_MINUTES_MS) {
        return 0; // Use cached rates
      }
    }

    const proxyUrl = this.marketProxyUrl().trim();
    if (!proxyUrl) return 0;

    try {
      const updatedRates: Record<string, number> = {};
      let updatedCount = 0;

      // Query exchange rates purely via Google Apps Script proxy
      const fxTickers: string[] = [];
      pairs.forEach(p => {
        const [base, quote] = p.split('/');
        fxTickers.push(`${base}${quote}`);
        fxTickers.push(`CURRENCY:${base}${quote}`);
        fxTickers.push(p);
      });

      const sep = proxyUrl.includes('?') ? '&' : '?';
      const reqUrl = `${proxyUrl}${sep}tickers=${encodeURIComponent(fxTickers.join(','))}`;
      let resp: Response | null = null;
      try {
        resp = await fetch(reqUrl, { signal: this.createAbortTimeout(25000) });
      } catch (err) {
        // Retry once on failure / cold start
        try {
          resp = await fetch(reqUrl, { signal: this.createAbortTimeout(20000) });
        } catch (retryErr) {
          console.warn('Exchange rates fetch retry failed:', retryErr);
        }
      }
      if (resp && resp.ok) {
        const data = await resp.json();
        if (data && typeof data === 'object') {
          pairs.forEach(pair => {
            const [base, quote] = pair.split('/');
            const sym1 = `${base}${quote}`;
            const sym2 = `CURRENCY:${base}${quote}`;
            const item = data[pair] || data[sym1] || data[sym2] || data[sym1.toUpperCase()] || data[sym2.toUpperCase()];
            const rate = typeof item?.price === 'number' ? item.price : (typeof item === 'number' ? item : null);
            if (rate && rate > 0) {
              updatedRates[pair] = parseFloat(rate.toFixed(6));
              updatedCount++;
            }
          });
        }
      }

      pairs.forEach(pair => {
        if (updatedRates[pair] === undefined) {
          const prev = this.exchangeRates()[pair];
          if (prev !== undefined) {
            updatedRates[pair] = prev;
          }
        }
      });

      if (updatedCount > 0) {
        this.exchangeRates.set(updatedRates);
        this.saveToStorage();
        const now = Date.now();
        this.lastRatesRefreshTime.set(now);
        localStorage.setItem('pt_last_rates_refresh_time', now.toString());
        if (!silent) this.showToast(`Successfully refreshed ${updatedCount} exchange rates!`, 'success');
      }
      return updatedCount;
    } catch (e) {
      console.warn('Exchange rates fetch failed:', e);
      if (!silent) this.showToast('Failed to fetch exchange rates.', 'error');
      return 0;
    }
  }

  public getValidDriveToken(): string | null {
    if (this.driveToken) return this.driveToken;
    try {
      const raw = localStorage.getItem(this.GDRIVE_TOKEN_KEY);
      if (!raw) {
        const legacyToken = localStorage.getItem('pt_google_access_token');
        const legacyExpiresAt = localStorage.getItem('pt_google_token_expires_at');
        if (legacyToken && legacyExpiresAt && parseInt(legacyExpiresAt, 10) > Date.now() + 60000) {
          this.driveToken = legacyToken;
          this.isGoogleConnected.set(true);
          return this.driveToken;
        }
        return null;
      }
      const parsed = JSON.parse(raw);
      // Ensure token is valid for at least 60 seconds into the future
      if (parsed.token && parsed.expiresAt && parsed.expiresAt > Date.now() + 60000) {
        this.driveToken = parsed.token;
        this.isGoogleConnected.set(true);
        return this.driveToken;
      } else {
        localStorage.removeItem(this.GDRIVE_TOKEN_KEY);
        this.driveToken = null;
      }
    } catch {
      localStorage.removeItem(this.GDRIVE_TOKEN_KEY);
      this.driveToken = null;
    }
    return null;
  }

  public getValidAccessToken(): string | null {
    return this.getValidDriveToken();
  }

  public async ensureFreshToken(): Promise<string | null> {
    const valid = this.getValidDriveToken();
    if (valid) return valid;
    if (this.isGoogleConnected() || (typeof localStorage !== 'undefined' && localStorage.getItem('pt_google_connected') === 'true')) {
      return await this.requestSilentAccessToken();
    }
    return null;
  }

  public async fetchGoogleAccountProfile(): Promise<void> {
    const token = this.getValidDriveToken();
    if (!token) return;
    try {
      const resp = await fetch('https://www.googleapis.com/drive/v3/about?fields=user', {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (resp.ok) {
        const data = await resp.json();
        if (data.user?.emailAddress) {
          this.googleUserEmail.set(data.user.emailAddress);
          localStorage.setItem(this.GDRIVE_USER_KEY, data.user.emailAddress);
          localStorage.setItem('pt_google_user_email', data.user.emailAddress);
        }
      }
    } catch (e) {
      console.warn('Failed to fetch Google profile', e);
    }
  }

  public initGoogleAuthIfPossible(): boolean {
    if (typeof google === 'undefined' || !google.accounts?.oauth2) return false;
    try {
      this.tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: this.googleClientId().trim(),
        scope: 'https://www.googleapis.com/auth/drive.file',
        callback: (response: any) => {
          if (response.error) {
            this.showToast('Google Auth Failed: ' + (response.error_description || response.error), 'error');
            this.pendingGoogleDriveAction = null;
            this.isGoogleSyncing.set(false);
            this.syncAction.set('idle');
            return;
          }
          this.driveToken = response.access_token;
          const expiresInSec = parseInt(response.expires_in, 10) || 3600;
          const expiresAt = Date.now() + expiresInSec * 1000;
          localStorage.setItem(this.GDRIVE_TOKEN_KEY, JSON.stringify({ token: this.driveToken, expiresAt }));
          localStorage.setItem('pt_google_connected', 'true');
          this.isGoogleConnected.set(true);
          this.fetchGoogleAccountProfile();

          if (this.pendingGoogleDriveAction) {
            const nextAction = this.pendingGoogleDriveAction;
            this.pendingGoogleDriveAction = null;
            this.showToast('Connected to Google Drive! Proceeding with sync...', 'info');
            nextAction();
          } else {
            this.showToast('Connected to Google Drive!', 'success');
          }
        }
      });
      return true;
    } catch (e) {
      console.warn('Google client init failed', e);
      return false;
    }
  }

  public connectGoogleDrive(pendingAction?: () => Promise<void> | void): void {
    if (pendingAction) {
      this.pendingGoogleDriveAction = pendingAction;
    }
    if (!this.tokenClient) {
      this.initGoogleAuthIfPossible();
    }
    if (this.tokenClient) {
      const requestConfig: any = { prompt: '' };
      const email = this.googleUserEmail() || localStorage.getItem(this.GDRIVE_USER_KEY) || localStorage.getItem('pt_google_user_email');
      if (email) {
        requestConfig.hint = email;
      }
      this.tokenClient.requestAccessToken(requestConfig);
    } else {
      this.pendingGoogleDriveAction = null;
      this.isGoogleSyncing.set(false);
      this.syncAction.set('idle');
      this.showToast('Google Auth script is loading or unavailable. Please check your connection.', 'error');
    }
  }

  public disconnectGoogleDrive(): void {
    const token = this.getValidDriveToken();
    if (token && typeof google !== 'undefined' && google.accounts?.oauth2?.revoke) {
      try {
        google.accounts.oauth2.revoke(token, () => {});
      } catch (e) {
        console.warn('Revoke failed', e);
      }
    }
    this.driveToken = null;
    this.driveFileIdCache = null;
    this.isGoogleConnected.set(false);
    this.googleUserEmail.set(null);
    this.lastGoogleSyncTime.set(null);
    localStorage.removeItem(this.GDRIVE_TOKEN_KEY);
    localStorage.removeItem(this.GDRIVE_USER_KEY);
    localStorage.removeItem('pt_google_connected');
    localStorage.removeItem('pt_google_access_token');
    localStorage.removeItem('pt_google_token_expires_at');
    localStorage.removeItem('pt_google_user_email');
    localStorage.removeItem('pt_last_google_sync');
    this.showToast('Disconnected from Google Drive.', 'info');
  }

  public requestSilentAccessToken(): Promise<string | null> {
    return new Promise<string | null>((resolve) => {
      if (!this.tokenClient) {
        this.initGoogleAuthIfPossible();
      }
      if (!this.tokenClient) {
        resolve(null);
        return;
      }
      const prevCallback = this.tokenClient.callback;
      this.tokenClient.callback = (resp: any) => {
        this.tokenClient.callback = prevCallback;
        if (resp && resp.access_token) {
          this.driveToken = resp.access_token;
          const expiresInSec = parseInt(resp.expires_in, 10) || 3600;
          const expiresAt = Date.now() + expiresInSec * 1000;
          localStorage.setItem(this.GDRIVE_TOKEN_KEY, JSON.stringify({ token: this.driveToken, expiresAt }));
          this.isGoogleConnected.set(true);
          resolve(resp.access_token);
        } else {
          resolve(null);
        }
      };
      const requestConfig: any = { prompt: '' };
      const email = this.googleUserEmail() || localStorage.getItem(this.GDRIVE_USER_KEY) || localStorage.getItem('pt_google_user_email');
      if (email) requestConfig.hint = email;
      try {
        this.tokenClient.requestAccessToken(requestConfig);
      } catch {
        resolve(null);
      }
    });
  }

  public formatDateTime(timestamp: number | null): string {
    if (!timestamp) return '';
    const d = new Date(timestamp);
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const month = months[d.getMonth()];
    const day = d.getDate();
    const year = d.getFullYear();
    const hours = String(d.getHours()).padStart(2, '0');
    const mins = String(d.getMinutes()).padStart(2, '0');
    return `${month} ${day}, ${year} at ${hours}:${mins}`;
  }

  public async findGoogleDriveFileId(fileName: string): Promise<string | null> {
    if (this.driveFileIdCache && this.driveFileIdCache.name === fileName) {
      return this.driveFileIdCache.id;
    }
    const token = this.getValidDriveToken();
    if (!token) return null;
    const q = encodeURIComponent(`name='${fileName}' and trashed=false`);
    const resp = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (resp.status === 401) {
      this.driveToken = null;
      localStorage.removeItem(this.GDRIVE_TOKEN_KEY);
      this.isGoogleConnected.set(false);
      throw new Error('Google session expired. Please sign in again.');
    }
    if (!resp.ok) return null;
    const data = await resp.json();
    if (data.files && data.files.length > 0) {
      this.driveFileIdCache = { name: fileName, id: data.files[0].id };
      return this.driveFileIdCache.id;
    }
    return null;
  }

  private async fetchDriveApi(url: string, options: RequestInit = {}): Promise<Response> {
    let token = await this.ensureFreshToken();
    const headers: Record<string, string> = {};
    if (options.headers) {
      if (options.headers instanceof Headers) {
        options.headers.forEach((val, key) => { headers[key] = val; });
      } else if (Array.isArray(options.headers)) {
        options.headers.forEach(([key, val]) => { headers[key] = val; });
      } else {
        Object.assign(headers, options.headers);
      }
    }
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    options.headers = headers;

    let resp = await fetch(url, options);

    if (resp.status === 401) {
      this.driveToken = null;
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(this.GDRIVE_TOKEN_KEY);
        localStorage.removeItem('pt_google_access_token');
        localStorage.removeItem('pt_google_token_expires_at');
      }
      const newToken = await this.requestSilentAccessToken();
      if (newToken) {
        headers['Authorization'] = `Bearer ${newToken}`;
        options.headers = headers;
        resp = await fetch(url, options);
      }
    }

    return resp;
  }

  private async findDriveFile(fileName: string): Promise<string | null> {
    if (this.driveFileIdCache && this.driveFileIdCache.name === fileName) return this.driveFileIdCache.id;
    try {
      const resp = await this.fetchDriveApi(
        `https://www.googleapis.com/drive/v3/files?q=name='${encodeURIComponent(fileName)}' and trashed=false&fields=files(id,name)`
      );
      if (!resp.ok) {
        throw new Error(`Search failed: ${resp.statusText}`);
      }
      const data = await resp.json();
      if (data.files && data.files.length > 0) {
        this.driveFileIdCache = { name: fileName, id: data.files[0].id };
        return data.files[0].id;
      }
      return null;
    } catch (e) {
      console.error('Error finding file on Google Drive', e);
      return null;
    }
  }

  private async createDriveFile(fileName: string, content: any): Promise<string | null> {
    try {
      const hash = content['hash'] || '';
      const metadata = {
        name: fileName,
        mimeType: 'application/json',
        properties: { contentHash: hash, lastUpdated: String(content['lastUpdated'] || '') }
      };

      const boundary = 'foo_bar_boundary';
      const multipartBody =
        `\r\n--${boundary}\r\n` +
        `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
        `${JSON.stringify(metadata)}\r\n` +
        `--${boundary}\r\n` +
        `Content-Type: application/json\r\n\r\n` +
        `${JSON.stringify(content)}\r\n` +
        `--${boundary}--`;

      const resp = await this.fetchDriveApi(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&keepRevisionForever=true',
        {
          method: 'POST',
          headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
          body: multipartBody
        }
      );
      if (!resp.ok) throw new Error(`Creation failed: ${resp.statusText}`);
      const data = await resp.json();
      if (data.id) this.pinDriveRevisions(data.id);
      return data.id;
    } catch (e) {
      console.error('Error creating file on Google Drive', e);
      return null;
    }
  }

  private async updateDriveFile(fileId: string, content: any): Promise<boolean> {
    try {
      const hash = content['hash'] || '';
      const metadata = {
        properties: { contentHash: hash, lastUpdated: String(content['lastUpdated'] || '') }
      };
      const boundary = 'foo_bar_boundary';
      const multipartBody =
        `\r\n--${boundary}\r\n` +
        `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
        `${JSON.stringify(metadata)}\r\n` +
        `--${boundary}\r\n` +
        `Content-Type: application/json\r\n\r\n` +
        `${JSON.stringify(content)}\r\n` +
        `--${boundary}--`;

      const resp = await this.fetchDriveApi(
        `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=multipart`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
          body: multipartBody
        }
      );
      if (resp.ok) this.pinDriveRevisions(fileId);
      return resp.ok;
    } catch (e) {
      console.error('Error updating file on Google Drive', e);
      return false;
    }
  }

  private async pinDriveRevisions(fileId: string) {
    try {
      const resp = await this.fetchDriveApi(
        `https://www.googleapis.com/drive/v3/files/${fileId}/revisions?fields=revisions(id,keepForever)`
      );
      if (!resp.ok) return;
      const data = await resp.json();
      if (data.revisions && Array.isArray(data.revisions)) {
        for (const rev of data.revisions) {
          if (!rev.keepForever) {
            await this.fetchDriveApi(
              `https://www.googleapis.com/drive/v3/files/${fileId}/revisions/${rev.id}`,
              {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ keepForever: true })
              }
            );
          }
        }
      }
    } catch (e) {
      console.warn('Error pinning Google Drive file revisions', e);
    }
  }

  private async downloadDriveFile(fileId: string): Promise<any | null> {
    try {
      const resp = await this.fetchDriveApi(
        `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`
      );
      if (!resp.ok) {
        throw new Error(`Download failed: ${resp.statusText}`);
      }
      return await resp.json();
    } catch (e) {
      console.error('Error downloading file from Google Drive', e);
      return null;
    }
  }

  private computeStringHash(str: string): string {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash |= 0;
    }
    return hash.toString(36);
  }

  public getLocalDataHash(): string {
    const data = this.buildLocalData();
    // Exclude volatile market prices and FX rates from upload trigger hash so price refreshes don't spam Drive
    const { lastUpdated, tickerConfigs, exchangeRates, historicalPrices, ...content } = data;
    return this.computeStringHash(JSON.stringify(content));
  }

  private autoUploadTimer: any = null;
  private cloudCheckTimer: any = null;
  private isUploading = false;

  public scheduleAutoUpload() {
    if (!this.autoSyncGoogleDrive() || !this.isGoogleConnected()) return;
    const currentHash = this.getLocalDataHash();
    if (this.lastSyncedJsonHash === currentHash) {
      return;
    }
    if (this.autoUploadTimer) clearTimeout(this.autoUploadTimer);
    this.autoUploadTimer = setTimeout(() => {
      this.uploadToGoogleDriveSilent();
    }, 3000);
  }

  private lastUploadErrorTime = 0;

  public async uploadToGoogleDriveSilent() {
    if (!this.autoSyncGoogleDrive() || !this.isGoogleConnected() || this.isUploading) return;
    const now = Date.now();
    if (this.lastUploadErrorTime && (now - this.lastUploadErrorTime < 5 * 60 * 1000)) return;

    const token = await this.ensureFreshToken();
    if (!token) return;

    const localData = this.buildLocalData();
    const currentHash = localData['hash'] as string;

    // In-memory shortcut
    if (this.lastSyncedJsonHash === currentHash) return;

    this.isUploading = true;
    try {
      const fileName = this.googleFileName().trim() || 'portfolio_tracker_transactions.json';

      // Compare against Drive property hash — no full download needed
      const fileDetails = await this.findDriveFileDetails(fileName);
      if (fileDetails?.hash === currentHash) {
        this.lastSyncedJsonHash = currentHash;
        return;
      }

      const fileId = fileDetails?.id ?? await this.findGoogleDriveFileId(fileName);
      let success = false;
      if (!fileId) {
        const newId = await this.createDriveFile(fileName, localData);
        success = !!newId;
        if (newId) this.driveFileIdCache = { name: fileName, id: newId };
      } else {
        success = await this.updateDriveFile(fileId, localData);
      }
      if (success) {
        this.lastSyncedJsonHash = currentHash;
        this.lastUpdated.set(localData['lastUpdated']);
        const successTime = Date.now();
        this.lastGoogleSyncTime.set(successTime);
        localStorage.setItem('pt_last_google_sync', successTime.toString());
        this.lastUploadErrorTime = 0;
      } else {
        this.lastUploadErrorTime = Date.now();
        this.lastSyncedJsonHash = currentHash;
      }
    } catch (e) {
      this.lastUploadErrorTime = Date.now();
      this.lastSyncedJsonHash = currentHash;
      console.warn('Silent Google Drive upload failed', e);
    } finally {
      this.isUploading = false;
    }
  }

  private async findDriveFileDetails(fileName: string): Promise<{ id: string; modifiedTime: string; hash?: string; lastUpdated?: number } | null> {
    try {
      const resp = await this.fetchDriveApi(
        `https://www.googleapis.com/drive/v3/files?q=name='${encodeURIComponent(fileName)}' and trashed=false&fields=files(id,name,modifiedTime,properties)`
      );
      if (!resp.ok) return null;
      const data = await resp.json();
      if (data.files && data.files.length > 0) {
        const f = data.files[0];
        this.driveFileIdCache = f.id;
        return {
          id: f.id,
          modifiedTime: f.modifiedTime,
          hash: f.properties?.contentHash,
          lastUpdated: f.properties?.lastUpdated ? parseInt(f.properties.lastUpdated, 10) : undefined
        };
      }
      return null;
    } catch (e) {
      return null;
    }
  }

  public checkForCloudUpdatesSilent(force: boolean = false) {
    if (this.cloudCheckTimer) clearTimeout(this.cloudCheckTimer);
    this.cloudCheckTimer = setTimeout(() => this.runCloudCheck(force), 500);
  }

  private async runCloudCheck(force: boolean = false) {
    if (!this.autoSyncGoogleDrive() || !this.isGoogleConnected() || this.isGoogleSyncing()) return;
    this.isGoogleSyncing.set(true);
    const token = await this.ensureFreshToken();
    if (!token) { this.isGoogleSyncing.set(false); return; }

    try {
      const fileName = this.googleFileName().trim() || 'portfolio_tracker_transactions.json';
      const fileDetails = await this.findDriveFileDetails(fileName);
      if (!fileDetails) return;

      const localData = this.buildLocalData();
      const localHash = localData['hash'] as string;

      // Hash from Drive property — no download needed to compare
      if (!force && fileDetails.hash && fileDetails.hash === localHash) {
        return;
      }

      const remoteTs = fileDetails.lastUpdated || 0;
      const localTs = this.lastUpdated() || 0;

      if (force || remoteTs > localTs) {
        // Remote is newer — download and apply
        const remoteData = await this.downloadDriveFile(fileDetails.id);
        if (!remoteData) return;
        this.applyRemoteData(remoteData);
        const syncTs = remoteTs > 0 ? remoteTs : Date.now();
        this.lastUpdated.set(syncTs);
        localStorage.setItem('pt_last_updated', syncTs.toString());
        const now = Date.now();
        this.lastGoogleSyncTime.set(now);
        localStorage.setItem('pt_last_google_sync', now.toString());
        if (force) {
          this.showToast('Synced from Google Drive', 'info');
        }
      } else if (localTs > remoteTs) {
        // Local is newer — push to Drive
        this.uploadToGoogleDriveSilent();
      }
    } catch (e) {
      console.warn('Silent Google Drive check failed', e);
    } finally {
      this.isGoogleSyncing.set(false);
    }
  }

  public applyRemoteData(remoteData: any) {
    if (!remoteData) return;
    if (remoteData.transactions) this.transactions.set(remoteData.transactions);
    if (remoteData.templates) this.templates.set(remoteData.templates);
    if (remoteData.tickerConfigs) this.tickerConfigs.set(remoteData.tickerConfigs);
    if (remoteData.customSectors) this.customSectors.set(remoteData.customSectors);
    if (remoteData.visibleCurrencies) this.visibleCurrencies.set(remoteData.visibleCurrencies);
    if (remoteData.persons && Array.isArray(remoteData.persons)) {
      this.persons.set(remoteData.persons);
    } else if (remoteData.personAName || remoteData.personBName) {
      const p: string[] = [];
      if (remoteData.personAName) p.push(remoteData.personAName);
      if (remoteData.personBName) p.push(remoteData.personBName);
      if (p.length > 0) this.persons.set(p);
    }
    if (remoteData.dateFormat) this.dateFormat.set(remoteData.dateFormat);
    if (remoteData.numberFormat) this.numberFormat.set(remoteData.numberFormat);
    if (remoteData.yearBasis) this.yearBasis.set(remoteData.yearBasis);
    if (remoteData.financialYearStartMonth !== undefined) this.financialYearStartMonth.set(Number(remoteData.financialYearStartMonth));
    if (remoteData.financialYearStartDay !== undefined) this.financialYearStartDay.set(Number(remoteData.financialYearStartDay));
    if (remoteData.costBasisMethod) this.costBasisMethod.set(remoteData.costBasisMethod);
    if (remoteData.splitAdjustedSources) this.splitAdjustedSources.set(remoteData.splitAdjustedSources);
    if (remoteData.disabledSources) this.disabledSources.set(remoteData.disabledSources);
    if (remoteData.showNameColumn !== undefined) this.showNameColumn.set(remoteData.showNameColumn);
    if (remoteData.showNameHoldings !== undefined) this.showNameHoldings.set(remoteData.showNameHoldings);
    if (remoteData.showNameRealized !== undefined) this.showNameRealized.set(remoteData.showNameRealized);
    if (remoteData.showNameTransactions !== undefined) this.showNameTransactions.set(remoteData.showNameTransactions);
    if (remoteData.showNameWishlist !== undefined) this.showNameWishlist.set(remoteData.showNameWishlist);
    if (remoteData.showPeWishlist !== undefined) this.showPeWishlist.set(remoteData.showPeWishlist);
    if (remoteData.showPeRatio !== undefined) this.showPeRatio.set(remoteData.showPeRatio);
    if (remoteData.peThresholds && Array.isArray(remoteData.peThresholds)) this.peThresholds.set(remoteData.peThresholds);
    if (remoteData.exchangeRates) this.exchangeRates.set(remoteData.exchangeRates);
    if (remoteData.useProperSectors !== undefined) this.useProperSectors.set(remoteData.useProperSectors);
    if (remoteData.historicalPrices) {
      this.historicalPrices.set(remoteData.historicalPrices);
      localStorage.setItem('pt_historical_prices', JSON.stringify(remoteData.historicalPrices));
    }
    if (remoteData.lastUpdated) this.lastUpdated.set(remoteData.lastUpdated);
    if (remoteData.simulatedTransactions !== undefined) this.simulatedTransactions.set(remoteData.simulatedTransactions);
    if (remoteData.isSimulationModeActive !== undefined) this.isSimulationModeActive.set(remoteData.isSimulationModeActive);
    if (remoteData.defaultCurrency) this.defaultCurrency.set(remoteData.defaultCurrency);
    if (remoteData.displayCurrency) this.displayCurrency.set(remoteData.displayCurrency);
    if (remoteData.taxRate !== undefined) this.taxRate.set(remoteData.taxRate !== null ? Number(remoteData.taxRate) : null);
    if (remoteData.taxExemptionLimit !== undefined) this.taxExemptionLimit.set(remoteData.taxExemptionLimit !== null ? Number(remoteData.taxExemptionLimit) : null);
    if (remoteData.taxExemptionCurrency) this.taxExemptionCurrency.set(remoteData.taxExemptionCurrency);
    if (remoteData.wishlist && Array.isArray(remoteData.wishlist)) this.wishlist.set(remoteData.wishlist);
    if (remoteData.splitsCache && typeof localStorage !== 'undefined') {
      localStorage.setItem('pt_splits_cache', JSON.stringify(remoteData.splitsCache));
    }
    this.saveToStorage();
    this.lastSyncedJsonHash = this.getLocalDataHash();
  }

  public formatNumber(val: number, decimals: number = 2): string {
    const isNegative = val < 0;
    const absVal = Math.abs(val);
    const fixed = absVal.toFixed(decimals);
    const parts = fixed.split('.');
    let integerPart = parts[0];
    const decimalPart = parts[1];

    const fmt = this.numberFormat();
    let thousandSep = ',';
    let decimalSep = '.';

    if (fmt === '1.234,56') {
      thousandSep = '.';
      decimalSep = ',';
    } else if (fmt === '1 234.56') {
      thousandSep = ' ';
      decimalSep = '.';
    } else if (fmt === '1 234,56') {
      thousandSep = ' ';
      decimalSep = ',';
    }

    if (thousandSep) {
      integerPart = integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, thousandSep);
    }

    return (isNegative ? '-' : '') + (decimals > 0 ? (integerPart + decimalSep + decimalPart) : integerPart);
  }

  public formatShares(val: number, maxDecimals: number = 4): string {
    const isNegative = val < 0;
    const absVal = Math.abs(val);
    
    // Check how many decimal places actually exist
    const str = absVal.toFixed(maxDecimals);
    const trimmed = str.replace(/\.?0+$/, '');
    const parts = trimmed.split('.');
    let integerPart = parts[0];
    const decimalPart = parts[1];

    const fmt = this.numberFormat();
    let thousandSep = ',';
    let decimalSep = '.';

    if (fmt === '1.234,56') {
      thousandSep = '.';
      decimalSep = ',';
    } else if (fmt === '1 234.56') {
      thousandSep = ' ';
      decimalSep = '.';
    } else if (fmt === '1 234,56') {
      thousandSep = ' ';
      decimalSep = ',';
    }

    if (thousandSep) {
      integerPart = integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, thousandSep);
    }

    return (isNegative ? '-' : '') + (decimalPart ? (integerPart + decimalSep + decimalPart) : integerPart);
  }

  public buildLocalData() {
    const cachedSplits = typeof localStorage !== 'undefined' ? localStorage.getItem('pt_splits_cache') : null;
    const payload: Record<string, any> = {
      version: '2.0',
      dbVersion: '2.0',
      transactions: this.transactions(),
      templates: this.templates(),
      tickerConfigs: this.tickerConfigs(),
      customSectors: this.customSectors(),
      visibleCurrencies: this.visibleCurrencies(),
      persons: this.persons(),
      dateFormat: this.dateFormat(),
      numberFormat: this.numberFormat(),
      yearBasis: this.yearBasis(),
      financialYearStartMonth: this.financialYearStartMonth(),
      financialYearStartDay: this.financialYearStartDay(),
      costBasisMethod: this.costBasisMethod(),
      useProperSectors: this.useProperSectors(),
      splitAdjustedSources: this.splitAdjustedSources(),
      disabledSources: this.disabledSources(),
      showNameColumn: this.showNameColumn(),
      showNameHoldings: this.showNameHoldings(),
      showNameRealized: this.showNameRealized(),
      showNameTransactions: this.showNameTransactions(),
      showNameWishlist: this.showNameWishlist(),
      showPeWishlist: this.showPeWishlist(),
      showPeRatio: this.showPeRatio(),
      peThresholds: this.peThresholds(),
      exchangeRates: this.exchangeRates(),
      historicalPrices: this.historicalPrices(),
      simulatedTransactions: this.simulatedTransactions(),
      isSimulationModeActive: this.isSimulationModeActive(),
      defaultCurrency: this.defaultCurrency(),
      displayCurrency: this.displayCurrency(),
      taxRate: this.taxRate(),
      taxExemptionLimit: this.taxExemptionLimit(),
      taxExemptionCurrency: this.taxExemptionCurrency(),
      wishlist: this.wishlist(),
      splitsCache: cachedSplits ? JSON.parse(cachedSplits) : null,
      lastUpdated: this.lastUpdated() || Date.now()
    };
    payload['hash'] = this.computeStringHash(JSON.stringify(payload));
    return payload;
  }

  public async uploadToGoogleDrive(): Promise<void> {
    const token = this.getValidDriveToken();
    if (!token) {
      this.syncAction.set('push');
      this.isGoogleSyncing.set(true);
      this.connectGoogleDrive(() => this.uploadToGoogleDrive());
      return;
    }
    this.syncAction.set('push');
    this.isGoogleSyncing.set(true);
    try {
      const fileName = this.googleFileName().trim() || 'portfolio_tracker_transactions.json';
      const fileId = await this.findGoogleDriveFileId(fileName);
      const localData = this.buildLocalData();
      const content = JSON.stringify(localData, null, 2);

      const metadata = {
        name: fileName,
        mimeType: 'application/json',
        properties: {
          contentHash: localData['hash'] || '',
          lastUpdated: String(localData['lastUpdated'] || Date.now())
        }
      };

      const boundary = '-------314159265358979323846';
      const delimiter = '\r\n--' + boundary + '\r\n';
      const closeDelim = '\r\n--' + boundary + '--';

      const multipartRequestBody =
        delimiter +
        'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
        JSON.stringify(metadata) +
        delimiter +
        'Content-Type: application/json\r\n\r\n' +
        content +
        closeDelim;

      const url = fileId
        ? `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=multipart`
        : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';
      const method = fileId ? 'PATCH' : 'POST';

      const resp = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': `multipart/related; boundary=${boundary}`
        },
        body: multipartRequestBody
      });

      if (resp.status === 401) {
        this.driveToken = null;
        localStorage.removeItem(this.GDRIVE_TOKEN_KEY);
        this.isGoogleConnected.set(false);
        throw new Error('Google session expired. Please sign in again.');
      }

      if (!resp.ok) throw new Error('Upload HTTP status ' + resp.status);
      const resJson = await resp.json();
      this.driveFileIdCache = { name: fileName, id: resJson.id };
      if (resJson.id) this.pinDriveRevisions(resJson.id);

      const now = Date.now();
      this.lastUpdated.set(localData['lastUpdated']);
      this.lastGoogleSyncTime.set(now);
      localStorage.setItem('pt_last_google_sync', now.toString());
      this.showToast('Uploaded backup to Google Drive!', 'success');
    } catch (e: any) {
      this.showToast('Google Drive upload failed: ' + (e?.message || e), 'error');
    } finally {
      this.isGoogleSyncing.set(false);
      this.syncAction.set('idle');
    }
  }

  public async downloadFromGoogleDrive(): Promise<void> {
    const token = this.getValidDriveToken();
    if (!token) {
      this.syncAction.set('pull');
      this.isGoogleSyncing.set(true);
      this.connectGoogleDrive(() => this.downloadFromGoogleDrive());
      return;
    }
    this.syncAction.set('pull');
    this.isGoogleSyncing.set(true);
    try {
      const fileName = this.googleFileName().trim() || 'portfolio_tracker_transactions.json';
      let fileId = await this.findGoogleDriveFileId(fileName);
      if (!fileId) {
        this.showToast(`File "${fileName}" not found in Google Drive.`, 'error');
        return;
      }

      const resp = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {
        headers: { Authorization: `Bearer ${token}` }
      });

      if (resp.status === 401) {
        this.driveToken = null;
        localStorage.removeItem(this.GDRIVE_TOKEN_KEY);
        this.isGoogleConnected.set(false);
        throw new Error('Google session expired. Please sign in again.');
      }

      if (!resp.ok) throw new Error('Download HTTP status ' + resp.status);
      const remoteData = await resp.json();
      this.applyRemoteData(remoteData);
      this.saveToStorage();
      const now = Date.now();
      this.lastGoogleSyncTime.set(now);
      localStorage.setItem('pt_last_google_sync', now.toString());
      this.showToast(`Downloaded from Google Drive (${this.transactions().length} transactions).`, 'success');
    } catch (e: any) {
      this.showToast('Google Drive download failed: ' + (e?.message || e), 'error');
    } finally {
      this.isGoogleSyncing.set(false);
      this.syncAction.set('idle');
    }
  }

  // Keep for backward compatibility
  public async syncWithGoogleDrive() {
    await this.uploadToGoogleDrive();
  }

  public getLastCompletedTradingDate(refDate: Date = new Date()): string {
    const d = new Date(refDate);
    const day = d.getDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat
    const hour = d.getUTCHours(); // US market closes at 21:00 UTC (16:00 EST)

    let daysToSubtract = 0;
    if (day === 0) { // Sunday -> Friday
      daysToSubtract = 2;
    } else if (day === 6) { // Saturday -> Friday
      daysToSubtract = 1;
    } else if (day === 1) { // Monday
      daysToSubtract = hour < 21 ? 3 : 0;
    } else { // Tuesday - Friday
      daysToSubtract = hour < 21 ? 1 : 0;
    }

    d.setDate(d.getDate() - daysToSubtract);
    return this.formatLocalDate(d);
  }

  public getTickerEarliestTxDate(ticker: string): string | null {
    const clean = ticker.toUpperCase().trim();
    let earliest: string | null = null;
    this.transactions().forEach(t => {
      if ((t.ticker || '').toUpperCase().trim() === clean && t.date) {
        const d = t.date.slice(0, 10);
        if (!earliest || d < earliest) earliest = d;
      }
    });
    return earliest;
  }

  public needsHistoricalFetch(ticker: string, requestedRange: string = '1mo'): boolean {
    const clean = ticker.toUpperCase().trim();
    if (!clean) return false;
    if (this.failedTickers.has(clean)) return false;

    const todayStr = this.formatLocalDate(new Date());
    // 1. If checked today, never check again today
    if (this.lastDailyFetchMap.get(clean) === todayStr) {
      return false;
    }

    const config = this.tickerConfigs()[clean];
    if (config && config.notFound) {
      const isFresh = !config.notFoundTime || (Date.now() - config.notFoundTime < 7 * 24 * 60 * 60 * 1000);
      if (isFresh) return false;
    }

    const tickerCache = this.historicalPrices()[clean];
    if (!tickerCache || Object.keys(tickerCache).length === 0) {
      return true; // No data at all for this ticker, must fetch
    }

    const cacheDates = Object.keys(tickerCache).sort();
    const minCachedDate = cacheDates[0];
    const maxCachedDate = cacheDates[cacheDates.length - 1];

    // Determine target start date based on requested range and first transaction
    const firstTx = this.getTickerEarliestTxDate(clean);
    
    // Determine limit date for requested range
    const limitDate = new Date();
    let daysNeeded = 30;
    if (requestedRange === '3mo') daysNeeded = 90;
    else if (requestedRange === '6mo') daysNeeded = 180;
    else if (requestedRange === '1y') daysNeeded = 365;
    else if (requestedRange === '2y') daysNeeded = 730;
    else if (requestedRange === '5y') daysNeeded = 1825;
    else if (requestedRange === 'max') daysNeeded = 10000;
    limitDate.setDate(limitDate.getDate() - daysNeeded);
    const limitDateStr = this.formatLocalDate(limitDate);

    // If first transaction is later than limitDateStr, we only need from first transaction
    const targetStartDate = (firstTx && firstTx > limitDateStr) ? firstTx : limitDateStr;

    // Past is covered if minCachedDate is on or before targetStartDate (with 4 days grace for weekends/holidays)
    const minCachedTime = new Date(minCachedDate).getTime();
    const targetStartTime = new Date(targetStartDate).getTime();
    const pastDiffDays = (minCachedTime - targetStartTime) / (1000 * 60 * 60 * 24);
    const pastCovered = pastDiffDays <= 4;

    // Recent is covered if maxCachedDate is >= last completed trading day
    const lastTradingDay = this.getLastCompletedTradingDate();
    const recentCovered = maxCachedDate >= lastTradingDay;

    if (pastCovered && recentCovered) {
      // Both past dates and latest dates are already in cache! Mark checked today and skip!
      this.lastDailyFetchMap.set(clean, todayStr);
      return false;
    }

    return true;
  }

  private isFetchingHistory = false;

  public async fetchHistoricalPricesForTickers(tickers: string[], requestedRange: string = '1mo') {
    if (this.isFetchingHistory) return;
    this.isFetchingHistory = true;

    try {
      const todayStr = this.formatLocalDate(new Date());
      const activeTickers = Array.from(new Set(tickers.map(t => t.toUpperCase().trim()).filter(Boolean)));
      const tickersToFetch = activeTickers.filter(t => this.needsHistoricalFetch(t, requestedRange));
      if (tickersToFetch.length === 0) return;

      const pricesObj = { ...this.historicalPrices() };
      let updated = false;

      for (const ticker of tickersToFetch) {
        if (this.lastDailyFetchMap.get(ticker) === todayStr) continue;

        const config = this.tickerConfigs()[ticker];
        const hasSplit = config && (config.splits?.length || (config.splitRatio && config.splitRatio > 1));
        const existingCache = pricesObj[ticker];
        let rangeToFetch = requestedRange;
        if (!hasSplit && existingCache && Object.keys(existingCache).length > 20) {
          const firstTx = this.getTickerEarliestTxDate(ticker);
          const cacheDates = Object.keys(existingCache).sort();
          if (!firstTx || cacheDates[0] <= firstTx) {
            rangeToFetch = '5d'; // Past dates are already cached! Only fetch missing recent days.
          }
        }

        let resolvedSymbol = (config && config.yahooSymbol) ? config.yahooSymbol : ticker;

        try {
          const targetUrl = `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(resolvedSymbol)}?range=${rangeToFetch}&interval=1d&events=split`;
          const resp = await this.fetchWithProxy(targetUrl, true);
          
          this.lastDailyFetchMap.set(ticker, todayStr);

          if (resp.status === 404) {
            this.failedTickers.add(ticker);
            continue;
          }

          if (resp.ok) {
            const json = await resp.json();
            const result = json.chart?.result?.[0];
            if (result) {
              const timestamps = result.timestamp || [];
              const closes = result.indicators?.quote?.[0]?.close || [];
              const tickerPrices: Record<string, number> = {};

              timestamps.forEach((ts: number, idx: number) => {
                const closeVal = closes[idx];
                if (closeVal !== null && !isNaN(closeVal) && closeVal > 0) {
                  const date = new Date(ts * 1000);
                  const dateStr = this.formatLocalDate(date);
                  tickerPrices[dateStr] = closeVal;
                }
              });

              if (Object.keys(tickerPrices).length > 0) {
                // Merge new prices with existing cached dates - NEVER overwrite with empty/partial data
                pricesObj[ticker] = { ...(pricesObj[ticker] || {}), ...tickerPrices };
                updated = true;
              }
            } else {
              this.failedTickers.add(ticker);
            }
          }
        } catch (e) {
          this.failedTickers.add(ticker);
        }

        await new Promise(resolve => setTimeout(resolve, 100));
      }

      if (updated) {
        this.historicalPrices.set({ ...pricesObj });
        localStorage.setItem('pt_historical_prices', JSON.stringify(pricesObj));
        this.saveToStorage();
      }
    } finally {
      this.isFetchingHistory = false;
    }
  }

  public getCurrencySymbol(curr: string): string {
    const symbols: any = {
      'USD': '$',
      'EUR': '€',
      'GBP': '£',
      'CHF': 'Fr.',
      'CAD': 'C$',
      'AUD': 'A$',
      'JPY': '¥',
      'INR': '₹'
    };
    return symbols[curr] || (curr + ' ');
  }

  public getCurrencyBtnLabel(curr: string): string {
    const symbols: any = {
      'USD': '$ USD',
      'EUR': '€ EUR',
      'GBP': '£ GBP',
      'CHF': 'Fr. CHF',
      'CAD': 'C$ CAD',
      'AUD': 'A$ AUD',
      'JPY': '¥ JPY',
      'INR': '₹ INR'
    };
    return symbols[curr] || curr;
  }

  public getCurrencyTooltip(curr: string): string {
    const c = curr.toUpperCase();
    if (c === 'EUR') {
      return 'EUR - Uses calendar year average exchange rate tax rule.';
    }
    return `${c} - Uses daily exchange rate on transaction date.`;
  }

  private proxyRoundRobinIdx = 0;

  private createAbortTimeout(ms: number): AbortSignal {
    if (typeof AbortSignal !== 'undefined' && typeof (AbortSignal as any).timeout === 'function') {
      return (AbortSignal as any).timeout(ms);
    }
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  }

  private async fetchWithProxy(targetUrl: string, cacheNoStore = false): Promise<Response> {
    let urlWithTs = targetUrl;
    if (cacheNoStore) {
      const sep = targetUrl.includes('?') ? '&' : '?';
      urlWithTs = `${targetUrl}${sep}_ts=${Date.now()}`;
    }

    const customProxy = this.marketProxyUrl().trim();
    if (customProxy) {
      try {
        const sep = customProxy.includes('?') ? '&' : '?';
        const proxyTarget = `${customProxy}${sep}url=${encodeURIComponent(urlWithTs)}`;
        const resp = await fetch(proxyTarget, {
          signal: this.createAbortTimeout(20000),
          ...(cacheNoStore ? { cache: 'no-store' } : {})
        });
        if (resp.ok || resp.status === 404) {
          return resp;
        }
      } catch (e) {
        // Google proxy error
      }
    }

    // Return safe synthetic response without attempting direct unproxied browser fetch (which triggers red CORS errors)
    return new Response(JSON.stringify({ error: 'Google proxy unavailable' }), {
      status: 503,
      statusText: 'Service Unavailable',
      headers: { 'Content-Type': 'application/json' }
    });
  }

  public async refreshMarketData(force: boolean = false) {
    if (this.isSyncing()) return;
    const now = Date.now();
    const last = this.lastRefreshTime();
    const THREE_MINUTES = 3 * 60 * 1000;
    
    // Strict 3-minute cooldown across page refreshes unless force clicked
    if (!force && last && (now - last < THREE_MINUTES)) return;

    this.isSyncing.set(true);
    // Mark refresh timestamp immediately to prevent rapid retry storms on failure/idle
    this.lastRefreshTime.set(now);
    localStorage.setItem('pt_last_refresh_time', now.toString());

    try {
      const stockUpdated = await this.loadMarketPricesApi(force, true);
      const fxUpdated = await this.loadExchangeRatesApi(force, true);

      if (stockUpdated > 0 || fxUpdated > 0) {
        const successTime = Date.now();
        this.lastRefreshTime.set(successTime);
        localStorage.setItem('pt_last_refresh_time', successTime.toString());
        if (force) {
          if (stockUpdated > 0) {
            this.showToast(`Successfully updated prices and exchange rates!`, 'success');
          } else {
            this.showToast(`Exchange rates updated. Stock market proxies unavailable (using cached stock prices).`, 'info');
          }
        }
      } else {
        if (force) {
          this.showToast('Could not reach market data proxies. Keeping existing prices.', 'error');
        }
      }
    } catch (e) {
      if (force) {
        this.showToast('Refresh failed.', 'error');
      }
      console.warn('Market sync failed:', e);
    } finally {
      this.isSyncing.set(false);
    }
  }

  public toggleTheme() {
    const next = this.theme() === 'dark' ? 'light' : 'dark';
    this.theme.set(next);
    localStorage.setItem('pt_theme', next);
    this.applyTheme(next);
  }

  public applyTheme(theme: 'dark' | 'light') {
    const root = document.documentElement;
    if (theme === 'light') {
      root.classList.add('light-theme');
      document.body.classList.add('light-theme');
    } else {
      root.classList.remove('light-theme');
      document.body.classList.remove('light-theme');
    }
  }

  public getSyncedTimeAgoText(): string {
    const last = this.lastRefreshTime();
    if (!last) return 'Never';
    const seconds = Math.floor((Date.now() - last) / 1000);
    if (seconds < 60) return 'Just now';
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    return `${hours}h ago`;
  }
}

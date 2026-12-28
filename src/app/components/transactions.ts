import { Component, inject, signal, computed, effect } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { PortfolioService } from '../services/portfolio.service';
import { Transaction } from '../models/transaction.model';

import { ImportComponent } from './import';

@Component({
  selector: 'app-transactions',
  standalone: true,
  imports: [CommonModule, FormsModule, ImportComponent],
  templateUrl: './transactions.html',
  styleUrl: './transactions.css'
})
export class TransactionsComponent {
  public service = inject(PortfolioService);

  public showAddForm = signal(false);
  public showImport = signal(false);
  public showCashTopUp = signal(false);
  public collapsedAccounts = signal<Record<string, boolean>>({});

  public toggleAccountCollapse(accountName: string) {
    this.collapsedAccounts.update(prev => ({
      ...prev,
      [accountName]: !prev[accountName]
    }));
  }

  public isAccountCollapsed(accountName: string): boolean {
    const groups = this.transactionsByAccount();
    // If only one account: always expanded
    if (groups.length <= 1) return false;
    // Multiple accounts: collapsed by default unless explicitly toggled open or actively filtering
    const explicitState = this.collapsedAccounts()[accountName];
    if (this.filterTicker().trim() || this.filterType() || this.filterSource().trim()) {
      return explicitState === undefined ? false : explicitState;
    }
    return explicitState === undefined ? true : explicitState;
  }
  public sortBy = signal<'date' | 'price' | 'ticker' | 'type' | 'quantity' | 'totalAmount' | 'name'>('date');
  public sortDirection = signal<'asc' | 'desc'>('desc');

  constructor() {
    const savedBy = localStorage.getItem('pt_tx_sort_by');
    if (savedBy) this.sortBy.set(savedBy as any);

    const savedDir = localStorage.getItem('pt_tx_sort_dir');
    if (savedDir) this.sortDirection.set(savedDir as any);

    effect(() => { localStorage.setItem('pt_tx_sort_by', this.sortBy()); });
    effect(() => { localStorage.setItem('pt_tx_sort_dir', this.sortDirection()); });
  }
  
  // Track expanded transaction row
  public expandedTxId = signal<string | null>(null);

  public displayCurrency = computed(() => {
    const globalCurr = this.service.displayCurrency();
    return globalCurr === 'native' ? this.service.defaultCurrency() : globalCurr;
  });

  public latestTransaction = computed(() => {
    const txs = this.service.transactions();
    if (!txs.length) return null;

    let latest: Transaction | null = null;
    let latestTime = -Infinity;

    for (const tx of txs) {
      if (!tx.date) continue;
      const t = new Date(tx.date).getTime();
      if (!isNaN(t) && t > latestTime) {
        latestTime = t;
        latest = tx;
      }
    }
    return latest;
  });

  public getAccountMetrics(accountName: string): { invested: string; currentValue: string } {
    const configs = this.service.tickerConfigs();
    const txs = this.service.transactions()
      .filter(t => (t.source || 'Manual Entries') === accountName && t.ticker)
      .sort((a, b) => {
        const diff = new Date(a.date).getTime() - new Date(b.date).getTime();
        if (diff !== 0) return diff;
        const order = (type: string) => (type === 'BUY' ? 1 : type === 'SELL' ? 2 : 3);
        return order((a.type || '').toUpperCase()) - order((b.type || '').toUpperCase());
      });

    const positions = new Map<string, { shares: number; costUsd: number }>();

    for (const tx of txs) {
      const type = (tx.type || '').toUpperCase();
      if (type !== 'BUY' && type !== 'SELL') continue;

      const ticker = tx.ticker.toUpperCase().trim();
      const rawQty = tx.quantity || 0;
      if (rawQty <= 0) continue;

      let adjustedQty = rawQty;
      const cfg = configs[ticker];
      if (cfg && (cfg.splits?.length || (cfg.splitRatio && cfg.splitRatio > 0 && cfg.splitRatio !== 1))) {
        const effectiveSplits: { date?: string; ratio: number }[] = [];
        if (cfg.splits?.length) effectiveSplits.push(...cfg.splits);
        if (cfg.splitRatio && cfg.splitRatio > 0 && cfg.splitRatio !== 1) {
          if (!effectiveSplits.some(s => s.ratio === cfg.splitRatio && (!cfg.splitDate || s.date === cfg.splitDate))) {
            effectiveSplits.push({ date: cfg.splitDate, ratio: cfg.splitRatio });
          }
        }
        const txYmd = this.service.normalizeDateYMD(tx.date);
        for (const sp of effectiveSplits) {
          if (!sp.ratio || sp.ratio <= 0 || sp.ratio === 1) continue;
          const spYmd = sp.date ? this.service.normalizeDateYMD(sp.date) : '';
          if (!spYmd || !txYmd || txYmd <= spYmd) {
            adjustedQty *= sp.ratio;
          }
        }
      }

      const curr = (tx.currency || 'USD').toUpperCase();
      const rateToUsd = curr === 'USD'
        ? 1.0
        : (tx.fxRate && tx.fxRate !== 1.0 ? tx.fxRate : this.service.getExchangeRate(curr, 'USD', tx.date));

      let pos = positions.get(ticker);
      if (!pos) {
        pos = { shares: 0, costUsd: 0 };
        positions.set(ticker, pos);
      }

      if (type === 'BUY') {
        let pureCost = tx.totalAmount || 0;
        if (tx.price && tx.price > 0) {
          pureCost = rawQty * tx.price;
        } else if ((tx.fees || 0) > 0 && pureCost > (tx.fees || 0)) {
          pureCost -= tx.fees || 0;
        }
        pos.shares += adjustedQty;
        pos.costUsd += pureCost * rateToUsd;
      } else {
        const avgCost = pos.shares > 0 ? pos.costUsd / pos.shares : 0;
        const costSold = adjustedQty * avgCost;
        pos.shares = Math.max(0, pos.shares - adjustedQty);
        pos.costUsd = Math.max(0, pos.costUsd - costSold);
      }
    }

    let totalCostUsd = 0;
    let totalValueUsd = 0;
    positions.forEach((pos, ticker) => {
      if (pos.shares <= 0.000001) return;
      totalCostUsd += pos.costUsd;

      const meta = configs[ticker];
      const priceNative = meta?.currentPrice || 0;
      const tickerCurrency = this.service.getTickerCurrency(ticker);
      const priceRateToUsd = this.service.getExchangeRate(tickerCurrency, 'USD');
      const priceUsd = priceNative > 0 ? priceNative * priceRateToUsd : (pos.costUsd / pos.shares);
      totalValueUsd += pos.shares * priceUsd;
    });

    const targetCurr = this.displayCurrency();
    const rate = this.service.getExchangeRate('USD', targetCurr);
    const symbol = this.service.getCurrencySymbol(targetCurr);
    return {
      invested: symbol + this.service.formatNumber(totalCostUsd * rate, 2),
      currentValue: symbol + this.service.formatNumber(totalValueUsd * rate, 2)
    };
  }

  // Filters State
  public filterTicker = signal('');
  public filterType = signal('');
  public filterSource = signal('');

  public newTxSource = 'Manual Entries';

  // Manual Transaction Form Model
  public newTx = {
    date: this.getLocalDateString(),
    ticker: '',
    type: 'BUY',
    quantity: 0,
    price: 0,
    totalAmount: 0,
    currency: 'USD',
    fxRate: 1.0,
    fees: 0,
  };

  public filteredTransactions = computed(() => {
    let txs = this.service.transactions();
    
    // Sort based on sortBy and sortDirection
    const dir = this.sortDirection();
    const field = this.sortBy();
    
    txs = [...txs].sort((a, b) => {
      let valA: any;
      let valB: any;
      
      if (field === 'date') {
        valA = new Date(a.date).getTime();
        valB = new Date(b.date).getTime();
      } else if (field === 'ticker') {
        valA = (a.ticker || '').toUpperCase();
        valB = (b.ticker || '').toUpperCase();
      } else if (field === 'type') {
        valA = a.type.toUpperCase();
        valB = b.type.toUpperCase();
      } else if (field === 'quantity') {
        valA = a.quantity || 0;
        valB = b.quantity || 0;
      } else if (field === 'price') {
        valA = a.price || 0;
        valB = b.price || 0;
      } else if (field === 'totalAmount') {
        valA = a.totalAmount || 0;
        valB = b.totalAmount || 0;
      } else if (field === 'name') {
        const nameA = this.service.tickerConfigs()[a.ticker]?.name || a.ticker || '';
        const nameB = this.service.tickerConfigs()[b.ticker]?.name || b.ticker || '';
        valA = nameA.toUpperCase();
        valB = nameB.toUpperCase();
      }
      
      if (valA < valB) return dir === 'asc' ? -1 : 1;
      if (valA > valB) return dir === 'asc' ? 1 : -1;
      
      // Secondary chronological fallback sort
      if (field !== 'date') {
        const timeA = new Date(a.date).getTime();
        const timeB = new Date(b.date).getTime();
        return timeA - timeB;
      }
      return 0;
    });

    // Filter out CASH TOP-UP transactions if hide checkbox is active
    if (!this.showCashTopUp()) {
      txs = txs.filter((t: Transaction) => t.type !== 'CASH TOP-UP');
    }

    if (this.filterTicker().trim()) {
      const q = this.filterTicker().toUpperCase().trim();
      txs = txs.filter((t: Transaction) => (t.ticker || '').toUpperCase().includes(q));
    }
    if (this.filterType()) {
      txs = txs.filter((t: Transaction) => t.type === this.filterType());
    }
    if (this.filterSource().trim()) {
      const src = this.filterSource().toLowerCase().trim();
      txs = txs.filter((t: Transaction) => t.source.toLowerCase().includes(src));
    }

    return txs;
  });

  public transactionsByAccount = computed(() => {
    const txs = this.filteredTransactions();
    const groups: Record<string, Transaction[]> = {};
    
    txs.forEach((tx) => {
      const acc = tx.source || 'Manual Entries';
      if (!groups[acc]) {
        groups[acc] = [];
      }
      groups[acc].push(tx);
    });
    
    return Object.entries(groups)
      .map(([name, list]) => ({ name, list }))
      .sort((a, b) => a.name.localeCompare(b.name));
  });

  public getTypeBadgeClass(type: string): string {
    switch (type) {
      case 'BUY': return 'badge-success';
      case 'SELL': return 'badge-danger';
      case 'DIVIDEND': return 'badge-info';
      default: return 'badge-info';
    }
  }

  public isSplit(tx: Transaction): boolean {
    if (tx.type === 'DIVIDEND') {
      return tx.personBCostBasis > 0 && tx.personACostBasis > 0;
    }
    return tx.personBShares > 0 && tx.personAShares > 0;
  }

  public setSort(field: 'date' | 'price' | 'ticker' | 'type' | 'quantity' | 'totalAmount' | 'name') {
    if (this.sortBy() === field) {
      this.sortDirection.update((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      this.sortBy.set(field);
      this.sortDirection.set(field === 'ticker' || field === 'type' ? 'asc' : 'desc');
    }
  }

  public toggleOwner(tx: Transaction, event: Event) {
    event.stopPropagation();
    if (tx.personBShares === 0) {
      // Toggle to 100% Person B
      this.service.updateTransactionAllocation(tx.id, tx.quantity, tx.totalAmount);
    } else {
      // Toggle to 100% Person A
      this.service.updateTransactionAllocation(tx.id, 0, 0);
    }
  }

  public async recalculateDividends() {
    const confirm = await this.service.showConfirm(
      'Recalculate Dividend Splits?',
      'This will check all dividend transactions against your historical BUY and SELL holdings on each dividend date, and automatically split the dividend proportionally based on who held shares at that time. Do you want to proceed?'
    );
    if (!confirm) return;

    const count = this.service.recalculateAllDividendSplits(true);
    if (count > 0) {
      this.service.showToast(`Successfully updated ${count} dividend ${count === 1 ? 'split' : 'splits'} based on historical holdings.`, 'success');
    } else {
      this.service.showToast('All dividend transactions already match historical share holdings.', 'info');
    }
  }

  // Drawer Tab & Editing State ('ownership' is default)
  public editingTxMap = signal<Record<string, Transaction>>({});
  public activeDrawerTab = signal<Record<string, 'ownership' | 'edit'>>({});

  public setDrawerTab(txId: string, tab: 'ownership' | 'edit') {
    if (tab === 'edit' && !this.editingTxMap()[txId]) {
      const tx = this.service.transactions().find(t => t.id === txId);
      if (tx) {
        const copy = JSON.parse(JSON.stringify(tx));
        this.editingTxMap.update(prev => ({ ...prev, [txId]: copy }));
      }
    }
    this.activeDrawerTab.update(prev => ({ ...prev, [txId]: tab }));
  }

  public getEditingTx(tx: Transaction): Transaction {
    return this.editingTxMap()[tx.id] || tx;
  }

  public onEditQuantityPriceChange(txId: string) {
    const edit = this.editingTxMap()[txId];
    if (!edit) return;
    const qty = Number(edit.quantity) || 0;
    const price = Number(edit.price) || 0;
    if (qty >= 0 && price >= 0) {
      edit.totalAmount = parseFloat((qty * price).toFixed(2));
    }
  }

  public saveEditedTransaction(tx: Transaction) {
    const edit = this.editingTxMap()[tx.id];
    if (!edit) return;

    if (edit.quantity < 0 || edit.price < 0 || edit.totalAmount < 0) {
      this.service.showToast('Values cannot be negative.', 'error');
      return;
    }

    this.service.transactions.update(prev => {
      return prev.map(t => {
        if (t.id === tx.id) {
          const qty = Number(edit.quantity) || 0;
          const amt = Number(edit.totalAmount) || 0;

          let bShares = Number(t.personBShares) || 0;
          if (bShares > qty) bShares = qty;
          const aShares = parseFloat((qty - bShares).toFixed(6));

          let bCost = Number(t.personBCostBasis) || 0;
          if (bCost > amt) bCost = amt;
          const aCost = parseFloat((amt - bCost).toFixed(2));

          return {
            ...t,
            date: edit.date || t.date,
            ticker: (edit.ticker || t.ticker || '').toUpperCase().trim(),
            type: edit.type || t.type,
            quantity: qty,
            price: Number(edit.price) || 0,
            totalAmount: amt,
            fees: Number(edit.fees) || 0,
            currency: edit.currency || t.currency,
            source: (edit.source || t.source || 'Manual Entries').trim(),
            personBShares: bShares,
            personAShares: aShares,
            personBCostBasis: bCost,
            personACostBasis: aCost
          };
        }
        return t;
      });
    });

    this.service.saveToStorage();
    this.service.showToast(`Saved changes for ${edit.ticker || tx.ticker}!`, 'success');
  }

  public toggleExpand(txId: string) {
    if (this.expandedTxId() === txId) {
      this.expandedTxId.set(null);
    } else {
      this.expandedTxId.set(txId);
      // Pre-initialize drawer state on expand (defaults to 'ownership')
      if (!this.activeDrawerTab()[txId]) {
        this.activeDrawerTab.update(prev => ({ ...prev, [txId]: 'ownership' }));
      }
      const tx = this.service.transactions().find(t => t.id === txId);
      if (tx && !this.editingTxMap()[txId]) {
        const copy = JSON.parse(JSON.stringify(tx));
        this.editingTxMap.update(prev => ({ ...prev, [txId]: copy }));
      }
    }
  }

  // Pill visualizer helpers
  public getPillWidth(tx: Transaction, owner: 'A' | 'B'): number {
    if (tx.type === 'DIVIDEND' || tx.quantity === 0) {
      const totalCost = tx.totalAmount;
      if (totalCost === 0) return owner === 'A' ? 100 : 0;
      const val = owner === 'A' ? tx.personACostBasis : tx.personBCostBasis;
      return (val / totalCost) * 100;
    }
    
    const total = tx.quantity;
    if (total === 0) return owner === 'A' ? 100 : 0;
    const val = owner === 'A' ? tx.personAShares : tx.personBShares;
    return (val / total) * 100;
  }

  public getPillLabel(tx: Transaction, owner: 'A' | 'B'): string {
    const pct = this.getPillWidth(tx, owner);
    if (pct < 15) return ''; // don't write label if too narrow
    
    const name = owner === 'A' ? this.service.personAName() : this.service.personBName();
    return `${name} (${Math.round(pct)}%)`;
  }

  // Allocation modes: allA, allB, split
  public getAllocationMode(tx: Transaction): 'allA' | 'allB' | 'split' {
    if (tx.personBShares === 0) return 'allA';
    if (tx.personAShares === 0) return 'allB';
    return 'split';
  }

  public setAllocationMode(tx: Transaction, mode: 'allA' | 'allB' | 'split') {
    if (mode === 'allA') {
      this.service.updateTransactionAllocation(tx.id, 0, 0);
    } else if (mode === 'allB') {
      this.service.updateTransactionAllocation(tx.id, tx.quantity, tx.totalAmount);
    } else {
      // Initialize custom split to 50/50
      const bShares = parseFloat((tx.quantity * 0.5).toFixed(6));
      const bCost = parseFloat((tx.totalAmount * 0.5).toFixed(2));
      this.service.updateTransactionAllocation(tx.id, bShares, bCost);
    }
  }

  // Handle custom share splits (Taylor's shares) - auto calculates cost Basis
  public onSharesSplitChange(tx: Transaction, event: Event) {
    const valStr = (event.target as HTMLInputElement).value;
    let sharesVal = parseFloat(valStr);
    
    if (isNaN(sharesVal) || sharesVal < 0) sharesVal = 0;
    const clampedShares = Math.min(tx.quantity, sharesVal);

    // Auto Proportional Cost Basis
    let calculatedCost = 0;
    if (tx.quantity > 0) {
      calculatedCost = parseFloat(((clampedShares / tx.quantity) * tx.totalAmount).toFixed(2));
    }

    this.service.updateTransactionAllocation(tx.id, clampedShares, calculatedCost);
  }



  public getSharePct(tx: Transaction, owner: 'A' | 'B'): number {
    if (tx.quantity === 0) return owner === 'A' ? 100 : 0;
    const shares = owner === 'A' ? tx.personAShares : tx.personBShares;
    return (shares / tx.quantity) * 100;
  }

  public async deleteTx(id: string) {
    const ok = await this.service.showConfirm('Delete Transaction', 'Are you sure you want to delete this transaction?');
    if (ok) {
      this.service.deleteTransaction(id);
      if (this.expandedTxId() === id) {
        this.expandedTxId.set(null);
      }
      this.service.showToast('Transaction deleted successfully.', 'info');
    }
  }

  public async clearAllTransactions() {
    const ok = await this.service.showConfirm(
      'Clear All Ledger Data',
      'WARNING: Are you sure you want to delete ALL transactions in the ledger? This action is irreversible.'
    );
    if (ok) {
      this.service.clearAllData();
      this.expandedTxId.set(null);
      this.service.showToast('All transactions cleared successfully.', 'info');
    }
  }

  public submitManualTx() {
    if (!this.newTx.ticker.trim()) {
      this.service.showToast('Error: Stock transactions require a ticker symbol.', 'error');
      return;
    }
    if (this.newTx.totalAmount <= 0) {
      if (this.newTx.quantity > 0 && this.newTx.price > 0) {
        this.newTx.totalAmount = this.newTx.quantity * this.newTx.price;
      } else {
        this.service.showToast('Error: Total Amount must be greater than 0.', 'error');
        return;
      }
    }

    const id = 'tx-' + Math.random().toString(36).substr(2, 9) + '-' + Date.now();
    const createdTx: Transaction = {
      id,
      date: new Date(this.newTx.date).toISOString(),
      ticker: this.newTx.ticker.toUpperCase().trim(),
      type: this.newTx.type,
      quantity: this.newTx.quantity,
      price: this.newTx.price || (this.newTx.quantity > 0 ? (this.newTx.totalAmount / this.newTx.quantity) : 0),
      totalAmount: this.newTx.totalAmount,
      currency: this.newTx.currency.toUpperCase().trim() || 'USD',
      fxRate: this.newTx.fxRate || 1.0,
      source: this.newTxSource.trim() || 'Manual Entries',
      personBShares: 0,
      personBCostBasis: 0,
      personAShares: this.newTx.quantity,
      personACostBasis: this.newTx.totalAmount,
      manualAllocation: false,
      fees: this.newTx.fees || 0,
    };

    this.service.addTransactions([createdTx]);

    // Reset Form
    this.newTx = {
      date: this.getLocalDateString(),
      ticker: '',
      type: 'BUY',
      quantity: 0,
      price: 0,
      totalAmount: 0,
      currency: 'USD',
      fxRate: 1.0,
      fees: 0,
    };
    this.showAddForm.set(false);
  }

  private getLocalDateString(): string {
    const tzoffset = (new Date()).getTimezoneOffset() * 60000;
    const localISOTime = (new Date(Date.now() - tzoffset)).toISOString().slice(0, 16);
    return localISOTime;
  }

  public isSourceDisabled(source: string): boolean {
    return this.service.disabledSources().includes(source);
  }

  public toggleSourceDisabled(source: string) {
    const current = this.service.disabledSources();
    if (current.includes(source)) {
      this.service.disabledSources.set(current.filter(s => s !== source));
      this.service.showToast(`Enabled account: ${source}`, 'success');
    } else {
      this.service.disabledSources.set([...current, source]);
      this.service.showToast(`Disabled account: ${source}`, 'info');
    }
    this.service.saveToStorage();
  }

  public deleteAccount(source: string) {
    const count = this.service.transactions().filter(tx => (tx.source || 'Manual Entries') === source).length;
    if (confirm(`Delete all ${count} transactions from "${source}"? This cannot be undone.`)) {
      const remaining = this.service.transactions().filter(tx => (tx.source || 'Manual Entries') !== source);
      this.service.transactions.set(remaining);
      // Also remove from disabled sources if it was there
      this.service.disabledSources.set(this.service.disabledSources().filter(s => s !== source));
      this.service.saveToStorage();
      this.service.showToast(`Deleted ${count} transactions from "${source}"`, 'success');
    }
  }

  public trackByAccount(index: number, item: any): string {
    return item.name;
  }

  public trackByTx(index: number, item: any): string {
    return item.id;
  }
}

// ==================== API 配置 ====================
const API = {
    DATA: 'https://data-api.polymarket.com',
    GAMMA: 'https://gamma-api.polymarket.com',
    CLOB: 'https://clob.polymarket.com',
};

// ==================== 全局状态 ====================
let allTrades = [];
let allPositions = [];
let marketCache = {};
let currentPage = 0;
const PAGE_SIZE = 50;
let currentChartTokenId = null;
let currentChart = null;

// ==================== 主入口 ====================
async function fetchUserData() {
    const address = document.getElementById('walletAddress').value.trim();
    
    // 验证地址格式
    if (!address || !address.match(/^0x[a-fA-F0-9]{40}$/)) {
        showError('请输入有效的以太坊钱包地址 (0x 开头，42个字符)');
        return;
    }

    hideError();
    setLoading(true);
    
    // 保存地址到 localStorage
    localStorage.setItem('poly_wallet', address);

    try {
        // 并行获取交易和持仓数据
        setLoadingText('正在获取交易记录...');
        const [trades, positions] = await Promise.all([
            fetchTrades(address),
            fetchPositions(address)
        ]);

        allTrades = trades;
        allPositions = positions;

        // 获取相关市场信息
        setLoadingText('正在获取市场信息...');
        await enrichWithMarketData(trades, positions);

        // 渲染UI
        setLoading(false);
        renderStats();
        renderPositions();
        renderTrades();

        // 显示各面板
        show('statsPanel');
        if (positions.length > 0) show('positionsSection');
        show('tradesSection');

    } catch (err) {
        setLoading(false);
        showError(`获取数据失败: ${err.message}。请检查钱包地址是否正确，或稍后重试。`);
        console.error(err);
    }
}

// ==================== API 请求 ====================
async function fetchTrades(address) {
    let allResults = [];
    let cursor = null;
    let page = 0;
    const maxPages = 10; // 最多拉10页，防止无限循环
    
    while (page < maxPages) {
        let url = `${API.DATA}/activity?user=${address}&limit=100`;
        if (cursor) url += `&cursor=${cursor}`;
        
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`API 返回错误 ${resp.status}`);
        
        const data = await resp.json();
        
        if (Array.isArray(data)) {
            allResults = allResults.concat(data);
            break; // 如果直接返回数组，没有分页
        } else if (data.data || data.results || data.activities) {
            const items = data.data || data.results || data.activities;
            allResults = allResults.concat(items);
            cursor = data.next_cursor || data.nextCursor;
            if (!cursor || items.length === 0) break;
        } else {
            // 未知格式，尝试直接使用
            if (Object.keys(data).length > 0) {
                allResults.push(data);
            }
            break;
        }
        page++;
    }
    
    return allResults;
}

async function fetchPositions(address) {
    try {
        const resp = await fetch(`${API.DATA}/positions?user=${address}`);
        if (!resp.ok) return [];
        const data = await resp.json();
        return Array.isArray(data) ? data : (data.positions || data.data || []);
    } catch (e) {
        console.warn('获取持仓失败:', e);
        return [];
    }
}

async function fetchMarketInfo(marketId) {
    if (marketCache[marketId]) return marketCache[marketId];
    
    try {
        const resp = await fetch(`${API.GAMMA}/markets/${marketId}`);
        if (!resp.ok) return null;
        const data = await resp.json();
        marketCache[marketId] = data;
        return data;
    } catch (e) {
        return null;
    }
}

async function fetchPriceHistory(tokenId, interval = '6h', fidelity = 60) {
    try {
        const resp = await fetch(`${API.CLOB}/prices-history?market=${tokenId}&interval=${interval}&fidelity=${fidelity}`);
        if (!resp.ok) return [];
        const data = await resp.json();
        return data.history || data || [];
    } catch (e) {
        console.warn('获取价格历史失败:', e);
        return [];
    }
}

// ==================== 数据处理 ====================
async function enrichWithMarketData(trades, positions) {
    // 收集所有需要查询的市场ID
    const marketIds = new Set();
    
    trades.forEach(t => {
        const mid = t.market || t.marketId || t.market_id || t.conditionId || t.condition_id;
        if (mid) marketIds.add(mid);
    });
    
    positions.forEach(p => {
        const mid = p.market || p.marketId || p.market_id || p.conditionId || p.condition_id;
        if (mid) marketIds.add(mid);
    });

    // 批量获取市场信息 (最多20个并行)
    const ids = Array.from(marketIds).slice(0, 20);
    await Promise.all(ids.map(id => fetchMarketInfo(id)));
}

function getMarketName(trade) {
    const mid = trade.market || trade.marketId || trade.market_id || trade.conditionId || trade.condition_id;
    if (mid && marketCache[mid]) {
        return marketCache[mid].question || marketCache[mid].title || mid;
    }
    return trade.title || trade.question || trade.market_slug || trade.marketSlug || mid || '未知市场';
}

function getTokenId(trade) {
    return trade.asset || trade.assetId || trade.asset_id || trade.tokenId || trade.token_id || null;
}

// ==================== 失误判断 ====================
function analyzeTrade(trade) {
    const reasons = [];
    
    const price = parseFloat(trade.price || trade.avgPrice || trade.avg_price || 0);
    const side = (trade.side || trade.type || trade.action || '').toLowerCase();
    const size = parseFloat(trade.size || trade.amount || trade.quantity || 0);
    
    // 规则1: 买入价格极端 (>0.90 买Yes 或 <0.10 买No)
    if (side === 'buy' || side === 'b') {
        if (price > 0.90) {
            reasons.push('买入价格 > 0.90，风险收益比极差');
        }
        if (price < 0.05) {
            reasons.push('买入价格 < 0.05，市场可能即将结算为No');
        }
    }

    // 规则2: 卖出价格极低 (可能恐慌卖出)
    if (side === 'sell' || side === 's') {
        if (price < 0.10) {
            reasons.push('在极低价卖出，可能是恐慌清仓');
        }
    }

    // 规则3: 大额交易 (> $500)
    const amount = price * size;
    if (amount > 500) {
        reasons.push(`大额交易 ($${amount.toFixed(0)})，注意仓位管理`);
    }

    // 规则4: 检测同一市场短时间内反复交易 (之后在渲染时检查)

    return {
        isMistake: reasons.length > 0,
        reasons,
        severity: reasons.length >= 2 ? 'high' : (reasons.length === 1 ? 'medium' : 'none')
    };
}

// 检测频繁交易 (同一市场1小时内多次操作)
function detectFrequentTrading(trades) {
    const grouped = {};
    trades.forEach((t, idx) => {
        const mid = t.market || t.marketId || t.market_id || 'unknown';
        const time = new Date(t.timestamp || t.createdAt || t.created_at || t.time || 0).getTime();
        if (!grouped[mid]) grouped[mid] = [];
        grouped[mid].push({ time, idx });
    });

    const frequentIndices = new Set();
    Object.values(grouped).forEach(group => {
        group.sort((a, b) => a.time - b.time);
        for (let i = 1; i < group.length; i++) {
            if (group[i].time - group[i-1].time < 3600000) { // 1小时内
                frequentIndices.add(group[i].idx);
                frequentIndices.add(group[i-1].idx);
            }
        }
    });

    return frequentIndices;
}

// ==================== 渲染 ====================
function renderStats() {
    let winCount = 0, lossCount = 0, totalPnl = 0, mistakeCount = 0;
    
    allTrades.forEach(trade => {
        const pnl = parseFloat(trade.pnl || trade.profit || trade.realizedPnl || 0);
        if (pnl > 0) winCount++;
        else if (pnl < 0) lossCount++;
        totalPnl += pnl;

        const analysis = analyzeTrade(trade);
        if (analysis.isMistake) mistakeCount++;
    });

    const total = allTrades.length;
    const closed = winCount + lossCount;
    const winRate = closed > 0 ? ((winCount / closed) * 100).toFixed(1) : 0;

    document.getElementById('totalTrades').textContent = total;
    document.getElementById('winTrades').textContent = winCount;
    document.getElementById('lossTrades').textContent = lossCount;
    
    const pnlEl = document.getElementById('totalPnl');
    pnlEl.textContent = `$${totalPnl.toFixed(2)}`;
    pnlEl.className = `stat-value ${totalPnl >= 0 ? 'profit' : 'loss'}`;
    
    document.getElementById('winRate').textContent = `${winRate}%`;
    document.getElementById('mistakeCount').textContent = mistakeCount;
}

function renderPositions() {
    const tbody = document.getElementById('positionsBody');
    
    if (allPositions.length === 0) {
        hide('positionsSection');
        return;
    }

    tbody.innerHTML = allPositions.map(pos => {
        const market = getMarketName(pos);
        const size = parseFloat(pos.size || pos.amount || pos.quantity || pos.netPosition || 0);
        const avgPrice = parseFloat(pos.avgPrice || pos.avg_price || pos.cost || 0);
        const currentPrice = parseFloat(pos.currentPrice || pos.current_price || pos.price || 0);
        const direction = pos.outcome || pos.side || pos.direction || 'Yes';
        const unrealizedPnl = (currentPrice - avgPrice) * size;
        const pnlClass = unrealizedPnl >= 0 ? 'pnl-positive' : 'pnl-negative';
        const tokenId = getTokenId(pos);

        return `<tr>
            <td class="market-name" title="${market}">${truncate(market, 35)}</td>
            <td><span class="direction-${direction.toLowerCase()}">${direction}</span></td>
            <td>${size.toFixed(1)}</td>
            <td>${avgPrice.toFixed(3)}</td>
            <td>${currentPrice > 0 ? currentPrice.toFixed(3) : '-'}</td>
            <td class="${pnlClass}">${unrealizedPnl !== 0 ? '$' + unrealizedPnl.toFixed(2) : '-'}</td>
            <td>${tokenId ? `<button class="btn btn-secondary btn-small" onclick="showChart('${tokenId}', '${truncate(market, 30)}')">📊</button>` : '-'}</td>
        </tr>`;
    }).join('');
}

function renderTrades() {
    const tbody = document.getElementById('tradesBody');
    const filter = document.getElementById('filterStatus').value;
    const frequentIndices = detectFrequentTrading(allTrades);
    
    let filtered = allTrades;
    
    if (filter === 'mistake') {
        filtered = allTrades.filter((t, i) => {
            const a = analyzeTrade(t);
            return a.isMistake || frequentIndices.has(i);
        });
    } else if (filter === 'profit') {
        filtered = allTrades.filter(t => parseFloat(t.pnl || t.profit || 0) > 0);
    } else if (filter === 'loss') {
        filtered = allTrades.filter(t => parseFloat(t.pnl || t.profit || 0) < 0);
    }

    // 按时间排序(最新在前)
    filtered.sort((a, b) => {
        const timeA = new Date(a.timestamp || a.createdAt || a.created_at || a.time || 0).getTime();
        const timeB = new Date(b.timestamp || b.createdAt || b.created_at || b.time || 0).getTime();
        return timeB - timeA;
    });

    tbody.innerHTML = filtered.map((trade, idx) => {
        const market = getMarketName(trade);
        const time = formatTime(trade.timestamp || trade.createdAt || trade.created_at || trade.time);
        const side = (trade.side || trade.type || trade.action || 'buy').toLowerCase();
        const outcome = trade.outcome || trade.direction || '-';
        const price = parseFloat(trade.price || trade.avgPrice || trade.avg_price || 0);
        const size = parseFloat(trade.size || trade.amount || trade.quantity || 0);
        const amount = (price * size).toFixed(2);
        const tokenId = getTokenId(trade);
        
        const isBuy = side.includes('buy') || side === 'b';
        const typeClass = isBuy ? 'trade-type-buy' : 'trade-type-sell';
        const typeLabel = isBuy ? '买入' : '卖出';
        
        const analysis = analyzeTrade(trade);
        const isFrequent = frequentIndices.has(allTrades.indexOf(trade));
        
        let mistakeHtml;
        if (analysis.isMistake || isFrequent) {
            const allReasons = [...analysis.reasons];
            if (isFrequent) allReasons.push('频繁交易');
            mistakeHtml = `<span class="mistake-tag mistake-yes" title="${allReasons.join('\n')}">⚠️ ${allReasons[0]}</span>`;
        } else {
            mistakeHtml = `<span class="mistake-tag mistake-no">✓ 正常</span>`;
        }

        const chartBtn = tokenId 
            ? `<button class="btn btn-secondary btn-small" onclick="showChart('${tokenId}', '${truncate(market, 30).replace(/'/g, "\\'")}')">📊</button>`
            : '-';

        return `<tr>
            <td>${time}</td>
            <td class="market-name" title="${market}">${truncate(market, 30)}</td>
            <td><span class="direction-${(outcome || 'yes').toLowerCase()}">${outcome}</span></td>
            <td><span class="${typeClass}">${typeLabel}</span></td>
            <td>${price.toFixed(3)}</td>
            <td>${size.toFixed(1)}</td>
            <td>$${amount}</td>
            <td>${mistakeHtml}</td>
            <td>${chartBtn}</td>
        </tr>`;
    }).join('');

    if (filtered.length === 0) {
        tbody.innerHTML = `<tr><td colspan="9" style="text-align:center;padding:30px;color:var(--text-secondary)">暂无匹配的交易记录</td></tr>`;
    }
}

function filterTrades() {
    renderTrades();
}

// ==================== K线图 ====================
async function showChart(tokenId, marketName) {
    currentChartTokenId = tokenId;
    document.getElementById('chartTitle').textContent = `📈 ${marketName}`;
    document.getElementById('chartModal').classList.add('active');
    
    await loadChart(tokenId, '6h');
}

async function loadChart(tokenId, interval) {
    const container = document.getElementById('priceChart');
    container.innerHTML = '<p style="text-align:center;padding:60px;color:var(--text-secondary)">加载中...</p>';
    
    // 设置 fidelity 基于 interval
    const fidelityMap = { '1h': 1, '6h': 5, '1d': 15, '1w': 60 };
    const fidelity = fidelityMap[interval] || 5;
    
    const history = await fetchPriceHistory(tokenId, interval, fidelity);
    
    if (!history || history.length === 0) {
        container.innerHTML = '<p style="text-align:center;padding:60px;color:var(--text-secondary)">暂无价格历史数据</p>';
        return;
    }

    container.innerHTML = '';
    
    if (currentChart) {
        currentChart.remove();
        currentChart = null;
    }

    currentChart = LightweightCharts.createChart(container, {
        width: container.clientWidth,
        height: 330,
        layout: {
            background: { color: '#21262d' },
            textColor: '#8b949e',
        },
        grid: {
            vertLines: { color: '#30363d' },
            horzLines: { color: '#30363d' },
        },
        crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
        rightPriceScale: { borderColor: '#30363d' },
        timeScale: { borderColor: '#30363d', timeVisible: true },
    });

    const lineSeries = currentChart.addLineSeries({
        color: '#58a6ff',
        lineWidth: 2,
    });

    // 解析价格历史数据
    const chartData = history.map(point => {
        const time = Math.floor(new Date(point.t || point.time || point.timestamp).getTime() / 1000);
        const value = parseFloat(point.p || point.price || point.value || 0);
        return { time, value };
    }).filter(d => d.value > 0 && !isNaN(d.time)).sort((a, b) => a.time - b.time);

    if (chartData.length > 0) {
        lineSeries.setData(chartData);
        currentChart.timeScale().fitContent();
    }

    // 响应式
    new ResizeObserver(entries => {
        if (currentChart) {
            currentChart.applyOptions({ width: entries[0].contentRect.width });
        }
    }).observe(container);

    // 更新按钮状态
    document.querySelectorAll('.chart-controls .btn').forEach(btn => btn.classList.remove('active'));
    document.querySelector(`.chart-controls .btn[onclick*="${interval}"]`)?.classList.add('active');
}

async function changeInterval(interval) {
    if (currentChartTokenId) {
        await loadChart(currentChartTokenId, interval);
    }
}

function closeChartModal() {
    document.getElementById('chartModal').classList.remove('active');
    if (currentChart) {
        currentChart.remove();
        currentChart = null;
    }
}

// ==================== 导出 ====================
function exportCSV() {
    if (allTrades.length === 0) return;

    const headers = ['时间', '市场', '方向', '类型', '价格', '数量', '金额', '失误'];
    const rows = allTrades.map(trade => {
        const market = getMarketName(trade);
        const time = formatTime(trade.timestamp || trade.createdAt || trade.created_at || trade.time);
        const side = (trade.side || trade.type || trade.action || '').toLowerCase();
        const outcome = trade.outcome || trade.direction || '-';
        const price = parseFloat(trade.price || trade.avgPrice || 0);
        const size = parseFloat(trade.size || trade.amount || trade.quantity || 0);
        const amount = (price * size).toFixed(2);
        const analysis = analyzeTrade(trade);
        
        return [time, `"${market}"`, outcome, side, price, size, amount, analysis.isMistake ? '是' : '否'];
    });

    const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    const BOM = '\uFEFF';
    const blob = new Blob([BOM + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    
    const a = document.createElement('a');
    a.href = url;
    a.download = `polymarket_trades_${new Date().toISOString().slice(0,10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
}

// ==================== 工具函数 ====================
function formatTime(dateStr) {
    if (!dateStr) return '-';
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return '-';
    return `${d.getMonth()+1}/${d.getDate()} ${d.getHours().toString().padStart(2,'0')}:${d.getMinutes().toString().padStart(2,'0')}`;
}

function truncate(str, maxLen) {
    if (!str) return '';
    return str.length > maxLen ? str.substring(0, maxLen) + '...' : str;
}

function show(id) {
    document.getElementById(id).classList.remove('hidden');
}

function hide(id) {
    document.getElementById(id).classList.add('hidden');
}

function setLoading(loading) {
    if (loading) {
        show('loadingState');
        hide('statsPanel');
        hide('positionsSection');
        hide('tradesSection');
        document.getElementById('fetchBtn').disabled = true;
        document.getElementById('fetchBtnText').classList.add('hidden');
        document.getElementById('fetchBtnLoading').classList.remove('hidden');
    } else {
        hide('loadingState');
        document.getElementById('fetchBtn').disabled = false;
        document.getElementById('fetchBtnText').classList.remove('hidden');
        document.getElementById('fetchBtnLoading').classList.add('hidden');
    }
}

function setLoadingText(text) {
    document.getElementById('loadingText').textContent = text;
}

function showError(msg) {
    const el = document.getElementById('walletError');
    el.textContent = msg;
    el.classList.remove('hidden');
}

function hideError() {
    document.getElementById('walletError').classList.add('hidden');
}

// ==================== 初始化 ====================
document.addEventListener('DOMContentLoaded', function() {
    // 恢复上次的钱包地址
    const saved = localStorage.getItem('poly_wallet');
    if (saved) {
        document.getElementById('walletAddress').value = saved;
    }

    // Enter 键触发查询
    document.getElementById('walletAddress').addEventListener('keypress', function(e) {
        if (e.key === 'Enter') fetchUserData();
    });
});

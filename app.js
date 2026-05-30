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
let rawApiResponse = null; // 保存原始响应用于调试
let currentChart = null;
let currentChartTokenId = null;

// ==================== 主入口 ====================
async function fetchUserData() {
    const address = document.getElementById('walletAddress').value.trim();
    
    if (!address || !address.match(/^0x[a-fA-F0-9]{40}$/)) {
        showError('请输入有效的以太坊钱包地址 (0x 开头，42个字符)');
        return;
    }

    hideError();
    setLoading(true);
    localStorage.setItem('poly_wallet', address);

    try {
        setLoadingText('正在获取交易记录...');
        
        // 获取交易活动
        const activityData = await fetchActivity(address);
        rawApiResponse = activityData;
        
        // 获取持仓
        setLoadingText('正在获取持仓数据...');
        const positionsData = await fetchPositions(address);
        
        allTrades = activityData;
        allPositions = positionsData;

        console.log('=== 原始交易数据 (前3条) ===');
        console.log(JSON.stringify(activityData.slice(0, 3), null, 2));
        console.log('=== 原始持仓数据 (前3条) ===');
        console.log(JSON.stringify(positionsData.slice(0, 3), null, 2));

        setLoading(false);
        renderStats();
        renderPositions();
        renderTrades();

        show('statsPanel');
        if (positionsData.length > 0) show('positionsSection');
        show('tradesSection');

    } catch (err) {
        setLoading(false);
        showError(`获取数据失败: ${err.message}`);
        console.error('Fetch error:', err);
    }
}

// ==================== API 请求 ====================
async function fetchActivity(address) {
    let allResults = [];
    let offset = 0;
    const limit = 100;
    const maxPages = 5;
    
    for (let page = 0; page < maxPages; page++) {
        const url = `${API.DATA}/activity?user=${address}&limit=${limit}&offset=${offset}`;
        console.log('Fetching:', url);
        
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`Activity API 返回 ${resp.status}`);
        
        const data = await resp.json();
        console.log(`Page ${page} raw response type:`, typeof data, Array.isArray(data) ? `array[${data.length}]` : '');
        
        if (Array.isArray(data)) {
            allResults = allResults.concat(data);
            if (data.length < limit) break;
            offset += limit;
        } else if (data && typeof data === 'object') {
            // 可能是分页对象
            const items = data.data || data.results || data.activities || data.history || [];
            allResults = allResults.concat(items);
            if (!data.next_cursor && items.length < limit) break;
            offset += limit;
        } else {
            break;
        }
    }
    
    return allResults;
}

async function fetchPositions(address) {
    try {
        const url = `${API.DATA}/positions?user=${address}`;
        console.log('Fetching positions:', url);
        const resp = await fetch(url);
        if (!resp.ok) return [];
        const data = await resp.json();
        console.log('Positions response type:', typeof data, Array.isArray(data) ? `array[${data.length}]` : '');
        return Array.isArray(data) ? data : (data.positions || data.data || []);
    } catch (e) {
        console.warn('获取持仓失败:', e);
        return [];
    }
}

async function fetchPriceHistory(tokenId, interval = '6h', fidelity = 60) {
    try {
        const url = `${API.CLOB}/prices-history?market=${tokenId}&interval=${interval}&fidelity=${fidelity}`;
        const resp = await fetch(url);
        if (!resp.ok) return [];
        const data = await resp.json();
        return data.history || data || [];
    } catch (e) {
        console.warn('获取价格历史失败:', e);
        return [];
    }
}

// ==================== 通用字段提取 ====================
// 由于不确定API返回的确切字段名，用多个备选字段名来提取
function getField(obj, ...keys) {
    for (const key of keys) {
        if (obj[key] !== undefined && obj[key] !== null && obj[key] !== '') {
            return obj[key];
        }
    }
    return null;
}

function getTradeTitle(trade) {
    return getField(trade, 'title', 'question', 'market_slug', 'marketSlug', 'slug', 'market', 'eventTitle', 'event_title', 'name') || '未知市场';
}

function getTradeTime(trade) {
    return getField(trade, 'timestamp', 'createdAt', 'created_at', 'time', 'date', 'executedAt', 'executed_at', 'matchedAt', 'matched_at', 'tradeTimestamp');
}

function getTradeSide(trade) {
    const side = getField(trade, 'side', 'type', 'action', 'tradeType', 'trade_type');
    if (!side) return 'unknown';
    const s = side.toString().toUpperCase();
    if (s === 'BUY' || s === 'B' || s === 'BOUGHT' || s === '0') return 'BUY';
    if (s === 'SELL' || s === 'S' || s === 'SOLD' || s === '1') return 'SELL';
    return s;
}

function getTradePrice(trade) {
    const val = getField(trade, 'price', 'avgPrice', 'avg_price', 'tradePrice', 'trade_price', 'fillPrice', 'fill_price');
    return val !== null ? parseFloat(val) : 0;
}

function getTradeSize(trade) {
    const val = getField(trade, 'size', 'amount', 'quantity', 'shares', 'fillSize', 'fill_size');
    return val !== null ? parseFloat(val) : 0;
}

function getTradeUsdcAmount(trade) {
    const val = getField(trade, 'usdcSize', 'usdc_size', 'usdcAmount', 'usdc_amount', 'cashAmount', 'cost', 'value');
    if (val !== null) return parseFloat(val);
    // 如果没有直接的USDC金额，用 price * size 计算
    const price = getTradePrice(trade);
    const size = getTradeSize(trade);
    return price * size;
}

function getTradeOutcome(trade) {
    return getField(trade, 'outcome', 'direction', 'outcomeLabel', 'outcome_label') || '-';
}

function getTradeTokenId(trade) {
    return getField(trade, 'asset', 'assetId', 'asset_id', 'tokenId', 'token_id', 'clobTokenId', 'clob_token_id');
}

function getTradeConditionId(trade) {
    return getField(trade, 'conditionId', 'condition_id', 'marketId', 'market_id', 'market');
}

// ==================== 失误判断 ====================
function analyzeTrade(trade) {
    const reasons = [];
    const price = getTradePrice(trade);
    const side = getTradeSide(trade);
    const usdcAmount = getTradeUsdcAmount(trade);
    const outcome = getTradeOutcome(trade);

    if (side === 'BUY') {
        // 规则1: 买入Yes价格 > 0.90
        if (outcome.toLowerCase() === 'yes' && price > 0.90) {
            reasons.push('买入Yes价格 > 0.90，赔率极低');
        }
        // 规则2: 买入No价格 > 0.90（等于Yes < 0.10)
        if (outcome.toLowerCase() === 'no' && price > 0.90) {
            reasons.push('买入No价格 > 0.90，赔率极低');
        }
        // 规则3: 买入价格在极端低价 (可能是垃圾市场)
        if (price < 0.03 && price > 0) {
            reasons.push('买入价 < 0.03，可能是赌博式下注');
        }
    }

    if (side === 'SELL') {
        // 规则4: 极低价卖出 (可能恐慌)
        if (price < 0.08 && price > 0) {
            reasons.push('在极低价卖出，可能是恐慌割肉');
        }
    }

    // 规则5: 大额交易 (> $300)
    if (usdcAmount > 300) {
        reasons.push(`大额交易 ($${usdcAmount.toFixed(0)})，注意仓位管理`);
    }

    return {
        isMistake: reasons.length > 0,
        reasons,
        severity: reasons.length >= 2 ? 'high' : (reasons.length === 1 ? 'medium' : 'none')
    };
}

// 检测频繁交易
function detectFrequentTrading(trades) {
    const grouped = {};
    trades.forEach((t, idx) => {
        const mid = getTradeConditionId(t) || getTradeTitle(t);
        const time = new Date(getTradeTime(t) || 0).getTime();
        if (!grouped[mid]) grouped[mid] = [];
        grouped[mid].push({ time, idx });
    });

    const frequentIndices = new Set();
    Object.values(grouped).forEach(group => {
        group.sort((a, b) => a.time - b.time);
        for (let i = 1; i < group.length; i++) {
            const diff = group[i].time - group[i-1].time;
            if (diff > 0 && diff < 1800000) { // 30分钟内同一市场多次操作
                frequentIndices.add(group[i].idx);
                frequentIndices.add(group[i-1].idx);
            }
        }
    });

    return frequentIndices;
}

// ==================== 统计渲染 ====================
function renderStats() {
    let buyTotal = 0, sellTotal = 0;
    let buyCount = 0, sellCount = 0;
    let mistakeCount = 0;

    allTrades.forEach(trade => {
        const side = getTradeSide(trade);
        const amount = getTradeUsdcAmount(trade);
        
        if (side === 'BUY') {
            buyTotal += amount;
            buyCount++;
        } else if (side === 'SELL') {
            sellTotal += amount;
            sellCount++;
        }

        if (analyzeTrade(trade).isMistake) mistakeCount++;
    });

    // 粗略计算盈亏 (卖出总额 - 买入总额不准确，但至少给个大概)
    const estimatedPnl = sellTotal - buyTotal;
    const totalCount = allTrades.length;
    const winRate = sellCount > 0 ? ((sellCount / totalCount) * 100).toFixed(1) : '0';

    document.getElementById('totalTrades').textContent = totalCount;
    document.getElementById('winTrades').textContent = sellCount;
    document.getElementById('lossTrades').textContent = buyCount;
    
    const pnlEl = document.getElementById('totalPnl');
    pnlEl.textContent = `$${estimatedPnl.toFixed(2)}`;
    pnlEl.className = `stat-value ${estimatedPnl >= 0 ? 'profit' : 'loss'}`;
    
    document.getElementById('winRate').textContent = `${winRate}%`;
    document.getElementById('mistakeCount').textContent = mistakeCount;

    // 更改标签使其更准确
    document.querySelector('#winTrades').closest('.stat-card').querySelector('.stat-label').textContent = '卖出次数';
    document.querySelector('#lossTrades').closest('.stat-card').querySelector('.stat-label').textContent = '买入次数';
}

// ==================== 持仓渲染 ====================
function renderPositions() {
    const tbody = document.getElementById('positionsBody');
    
    if (allPositions.length === 0) {
        hide('positionsSection');
        return;
    }

    tbody.innerHTML = allPositions.map(pos => {
        const title = getField(pos, 'title', 'question', 'market_slug', 'marketSlug', 'slug', 'market', 'eventTitle', 'name') || '未知';
        const size = parseFloat(getField(pos, 'size', 'amount', 'quantity', 'netPosition', 'shares') || 0);
        const avgPrice = parseFloat(getField(pos, 'avgPrice', 'avg_price', 'averagePrice', 'average_price', 'initialPrice', 'buyAvgPrice') || 0);
        const curPrice = parseFloat(getField(pos, 'curPrice', 'currentPrice', 'current_price', 'price', 'lastPrice', 'last_price') || 0);
        const outcome = getField(pos, 'outcome', 'direction', 'side') || 'Yes';
        const tokenId = getField(pos, 'asset', 'assetId', 'asset_id', 'tokenId', 'token_id');
        
        const unrealizedPnl = curPrice > 0 ? (curPrice - avgPrice) * size : 0;
        const pnlClass = unrealizedPnl >= 0 ? 'pnl-positive' : 'pnl-negative';

        return `<tr>
            <td class="market-name" title="${title}">${truncate(title, 35)}</td>
            <td><span class="direction-${outcome.toLowerCase()}">${outcome}</span></td>
            <td>${size.toFixed(1)}</td>
            <td>${avgPrice > 0 ? avgPrice.toFixed(3) : '-'}</td>
            <td>${curPrice > 0 ? curPrice.toFixed(3) : '-'}</td>
            <td class="${pnlClass}">${unrealizedPnl !== 0 ? '$' + unrealizedPnl.toFixed(2) : '-'}</td>
            <td>${tokenId ? `<button class="btn btn-secondary btn-small" onclick="showChart('${tokenId}', '${escapeHtml(truncate(title, 30))}')">📊</button>` : '-'}</td>
        </tr>`;
    }).join('');
}

// ==================== 交易列表渲染 ====================
function renderTrades() {
    const tbody = document.getElementById('tradesBody');
    const filter = document.getElementById('filterStatus').value;
    const frequentIndices = detectFrequentTrading(allTrades);
    
    let filtered = [...allTrades];
    
    if (filter === 'mistake') {
        filtered = allTrades.filter((t, i) => analyzeTrade(t).isMistake || frequentIndices.has(i));
    } else if (filter === 'buy') {
        filtered = allTrades.filter(t => getTradeSide(t) === 'BUY');
    } else if (filter === 'sell') {
        filtered = allTrades.filter(t => getTradeSide(t) === 'SELL');
    }

    // 按时间排序
    filtered.sort((a, b) => {
        const timeA = new Date(getTradeTime(a) || 0).getTime();
        const timeB = new Date(getTradeTime(b) || 0).getTime();
        return timeB - timeA;
    });

    tbody.innerHTML = filtered.map((trade, idx) => {
        const title = getTradeTitle(trade);
        const time = formatTime(getTradeTime(trade));
        const side = getTradeSide(trade);
        const outcome = getTradeOutcome(trade);
        const price = getTradePrice(trade);
        const size = getTradeSize(trade);
        const usdcAmount = getTradeUsdcAmount(trade);
        const tokenId = getTradeTokenId(trade);
        
        const isBuy = side === 'BUY';
        const typeClass = isBuy ? 'trade-type-buy' : 'trade-type-sell';
        const typeLabel = isBuy ? '买入' : '卖出';
        
        const analysis = analyzeTrade(trade);
        const origIdx = allTrades.indexOf(trade);
        const isFrequent = frequentIndices.has(origIdx);
        
        let mistakeHtml;
        if (analysis.isMistake || isFrequent) {
            const allReasons = [...analysis.reasons];
            if (isFrequent) allReasons.push('频繁交易(30分钟内重复)');
            mistakeHtml = `<span class="mistake-tag mistake-yes" title="${allReasons.join('\n')}">⚠️ ${truncate(allReasons[0], 15)}</span>`;
        } else {
            mistakeHtml = `<span class="mistake-tag mistake-no">✓ 正常</span>`;
        }

        const chartBtn = tokenId 
            ? `<button class="btn btn-secondary btn-small" onclick="showChart('${tokenId}', '${escapeHtml(truncate(title, 25))}')">📊</button>`
            : '-';

        return `<tr>
            <td>${time}</td>
            <td class="market-name" title="${escapeHtml(title)}">${truncate(title, 30)}</td>
            <td><span class="direction-${(outcome || 'yes').toLowerCase()}">${outcome}</span></td>
            <td><span class="${typeClass}">${typeLabel}</span></td>
            <td>${price > 0 ? price.toFixed(3) : '-'}</td>
            <td>${size > 0 ? size.toFixed(1) : '-'}</td>
            <td>$${usdcAmount.toFixed(2)}</td>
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
        layout: { background: { color: '#21262d' }, textColor: '#8b949e' },
        grid: { vertLines: { color: '#30363d' }, horzLines: { color: '#30363d' } },
        crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
        rightPriceScale: { borderColor: '#30363d' },
        timeScale: { borderColor: '#30363d', timeVisible: true },
    });

    const lineSeries = currentChart.addLineSeries({ color: '#58a6ff', lineWidth: 2 });

    const chartData = history.map(point => {
        const time = Math.floor(new Date(point.t || point.time || point.timestamp).getTime() / 1000);
        const value = parseFloat(point.p || point.price || point.value || 0);
        return { time, value };
    }).filter(d => d.value > 0 && !isNaN(d.time)).sort((a, b) => a.time - b.time);

    if (chartData.length > 0) {
        lineSeries.setData(chartData);
        currentChart.timeScale().fitContent();
    } else {
        container.innerHTML = '<p style="text-align:center;padding:60px;color:var(--text-secondary)">数据格式无法解析</p>';
        return;
    }

    new ResizeObserver(entries => {
        if (currentChart) currentChart.applyOptions({ width: entries[0].contentRect.width });
    }).observe(container);

    // 更新按钮状态
    document.querySelectorAll('.chart-controls .btn').forEach(btn => btn.classList.remove('active'));
    const activeBtn = document.querySelector(`.chart-controls .btn[onclick*="${interval}"]`);
    if (activeBtn) activeBtn.classList.add('active');
}

async function changeInterval(interval) {
    if (currentChartTokenId) await loadChart(currentChartTokenId, interval);
}

function closeChartModal() {
    document.getElementById('chartModal').classList.remove('active');
    if (currentChart) { currentChart.remove(); currentChart = null; }
}

// ==================== 调试功能 ====================
function showRawData() {
    if (!rawApiResponse || rawApiResponse.length === 0) {
        alert('还没有数据，请先输入钱包地址并获取记录');
        return;
    }
    
    const sample = rawApiResponse.slice(0, 3);
    const text = JSON.stringify(sample, null, 2);
    
    // 创建一个调试弹窗
    const div = document.createElement('div');
    div.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.9);z-index:9999;padding:20px;overflow:auto;';
    div.innerHTML = `
        <div style="max-width:800px;margin:0 auto;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:15px;">
                <h3 style="color:#e6edf3;">API 原始返回数据 (前3条)</h3>
                <button onclick="this.parentElement.parentElement.parentElement.remove()" style="background:#f85149;border:none;color:white;padding:8px 16px;border-radius:6px;cursor:pointer;">关闭</button>
            </div>
            <pre style="background:#161b22;border:1px solid #30363d;border-radius:8px;padding:15px;color:#58a6ff;font-size:12px;overflow-x:auto;white-space:pre-wrap;">${escapeHtml(text)}</pre>
            <p style="color:#8b949e;margin-top:10px;font-size:0.85em;">💡 请将此数据截图发给我，我可以帮你修正字段解析。也可以按F12打开浏览器控制台查看完整日志。</p>
        </div>
    `;
    document.body.appendChild(div);
}

// ==================== 导出 ====================
function exportCSV() {
    if (allTrades.length === 0) return;

    const headers = ['时间', '市场', '方向', '类型', '价格', '数量', '金额(USDC)', '失误'];
    const rows = allTrades.map(trade => {
        const title = getTradeTitle(trade);
        const time = formatTime(getTradeTime(trade));
        const side = getTradeSide(trade);
        const outcome = getTradeOutcome(trade);
        const price = getTradePrice(trade);
        const size = getTradeSize(trade);
        const amount = getTradeUsdcAmount(trade);
        const analysis = analyzeTrade(trade);
        
        return [time, `"${title}"`, outcome, side === 'BUY' ? '买入' : '卖出', price.toFixed(3), size.toFixed(1), amount.toFixed(2), analysis.isMistake ? '是' : '否'];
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
    const year = d.getFullYear();
    const month = (d.getMonth()+1).toString().padStart(2,'0');
    const day = d.getDate().toString().padStart(2,'0');
    const hour = d.getHours().toString().padStart(2,'0');
    const min = d.getMinutes().toString().padStart(2,'0');
    return `${month}/${day} ${hour}:${min}`;
}

function truncate(str, maxLen) {
    if (!str) return '';
    return str.length > maxLen ? str.substring(0, maxLen) + '...' : str;
}

function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function show(id) { document.getElementById(id).classList.remove('hidden'); }
function hide(id) { document.getElementById(id).classList.add('hidden'); }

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
    const saved = localStorage.getItem('poly_wallet');
    if (saved) {
        document.getElementById('walletAddress').value = saved;
    }

    document.getElementById('walletAddress').addEventListener('keypress', function(e) {
        if (e.key === 'Enter') fetchUserData();
    });
});

// ==================== 数据管理 ====================
const STORAGE_KEY = 'polymarket_trades';

function getTrades() {
    const data = localStorage.getItem(STORAGE_KEY);
    return data ? JSON.parse(data) : [];
}

function saveTrades(trades) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(trades));
}

function generateId() {
    return Date.now().toString(36) + Math.random().toString(36).substr(2);
}

// ==================== 失误判断逻辑 ====================
function analyzeMistake(trade) {
    const reasons = [];
    
    // 只有在有卖出价格时才能判断
    if (trade.sellPrice === null || trade.sellPrice === undefined || trade.sellPrice === '') {
        return { isMistake: false, reasons: [], severity: 'none' };
    }

    const buyPrice = parseFloat(trade.buyPrice);
    const sellPrice = parseFloat(trade.sellPrice);
    const direction = trade.direction;
    
    // 计算盈亏比例
    let pnlPercent;
    if (direction === 'Yes') {
        pnlPercent = (sellPrice - buyPrice) / buyPrice;
    } else {
        pnlPercent = (buyPrice - sellPrice) / (1 - buyPrice);
    }

    // 规则1: 亏损超过30%
    if (pnlPercent < -0.30) {
        reasons.push('亏损超过30%，可能未设止损');
    }

    // 规则2: 买入价格过高(Yes方向)或过低(No方向)
    if (direction === 'Yes' && buyPrice > 0.85) {
        reasons.push('买入Yes价格过高(>0.85)，风险收益比不佳');
    }
    if (direction === 'No' && buyPrice < 0.15) {
        reasons.push('买入No价格过低(<0.15)，风险收益比不佳');
    }

    // 规则3: 分析K线数据 - 买入时价格处于高点
    if (trade.buyKlineData) {
        const prices = trade.buyKlineData.split(',').map(Number).filter(n => !isNaN(n));
        if (prices.length >= 3) {
            const maxPrice = Math.max(...prices);
            const minPrice = Math.min(...prices);
            const range = maxPrice - minPrice;
            
            if (direction === 'Yes' && range > 0) {
                // 如果买入价在K线的高位区域(上方25%)
                const position = (buyPrice - minPrice) / range;
                if (position > 0.75) {
                    reasons.push('买入时价格处于近期高位，可能追高');
                }
            }
            if (direction === 'No' && range > 0) {
                const position = (buyPrice - minPrice) / range;
                if (position < 0.25) {
                    reasons.push('买入No时价格处于近期低位，可能抄底过早');
                }
            }
        }
    }

    // 规则4: 持有时间过短且亏损(可能是冲动交易)
    if (trade.buyTime && trade.sellTime) {
        const holdMinutes = (new Date(trade.sellTime) - new Date(trade.buyTime)) / (1000 * 60);
        if (holdMinutes < 30 && pnlPercent < -0.05) {
            reasons.push('持仓不足30分钟即亏损卖出，可能是冲动交易');
        }
    }

    // 规则5: 手动标记
    if (trade.manualMistake) {
        reasons.push('手动标记为失误交易');
    }

    const isMistake = reasons.length > 0;
    let severity = 'none';
    if (reasons.length >= 3) severity = 'high';
    else if (reasons.length >= 1) severity = 'medium';

    return { isMistake, reasons, severity };
}

// ==================== 盈亏计算 ====================
function calculatePnl(trade) {
    if (!trade.sellPrice && trade.sellPrice !== 0) return null;
    
    const buyPrice = parseFloat(trade.buyPrice);
    const sellPrice = parseFloat(trade.sellPrice);
    const quantity = parseFloat(trade.quantity);
    
    if (trade.direction === 'Yes') {
        return (sellPrice - buyPrice) * quantity;
    } else {
        // No方向: 买入No等于做空Yes
        return ((1 - buyPrice) - (1 - sellPrice)) * quantity;
        // 简化为: (sellPrice - buyPrice) 对No来说是反的
        // No: 你买No在价格p，结算1则赚(1-p)，结算0则亏p
        // 实际: 买No @price, 卖No @sellPrice => (sellPrice - buyPrice) * qty (跟Yes一样的公式但方向相反)
    }
}

// ==================== UI 渲染 ====================
function renderTable() {
    const trades = getTrades();
    const tbody = document.getElementById('tradesBody');
    const emptyState = document.getElementById('emptyState');
    
    if (trades.length === 0) {
        tbody.innerHTML = '';
        emptyState.style.display = 'block';
        return;
    }
    
    emptyState.style.display = 'none';
    
    // 按买入时间倒序排列
    trades.sort((a, b) => new Date(b.buyTime) - new Date(a.buyTime));
    
    tbody.innerHTML = trades.map(trade => {
        const pnl = calculatePnl(trade);
        const analysis = analyzeMistake(trade);
        const pnlDisplay = pnl !== null ? `$${pnl.toFixed(2)}` : '持仓中';
        const pnlClass = pnl === null ? '' : (pnl >= 0 ? 'pnl-positive' : 'pnl-negative');
        
        let mistakeHtml;
        if (analysis.isMistake) {
            mistakeHtml = `<span class="mistake-tag mistake-yes">失误</span>`;
        } else if (trade.manualMistake) {
            mistakeHtml = `<span class="mistake-tag mistake-warning">待确认</span>`;
        } else {
            mistakeHtml = `<span class="mistake-tag mistake-no">正常</span>`;
        }

        const buyTimeDisplay = trade.buyTime ? formatDateTime(trade.buyTime) : '-';
        const sellTimeDisplay = trade.sellTime ? formatDateTime(trade.sellTime) : '-';
        const sellPriceDisplay = (trade.sellPrice !== null && trade.sellPrice !== undefined && trade.sellPrice !== '') 
            ? parseFloat(trade.sellPrice).toFixed(3) : '-';

        return `<tr>
            <td title="${trade.marketName}">${truncate(trade.marketName, 25)}</td>
            <td><span class="direction-${trade.direction.toLowerCase()}">${trade.direction}</span></td>
            <td>${parseFloat(trade.buyPrice).toFixed(3)}</td>
            <td>${parseFloat(trade.quantity).toFixed(1)}</td>
            <td>${buyTimeDisplay}</td>
            <td>${sellPriceDisplay}</td>
            <td>${sellTimeDisplay}</td>
            <td class="${pnlClass}">${pnlDisplay}</td>
            <td>${mistakeHtml}</td>
            <td>
                <div class="action-btns">
                    <button class="btn btn-secondary btn-small" onclick="viewChart('${trade.id}')">📊</button>
                    <button class="btn btn-secondary btn-small" onclick="editTrade('${trade.id}')">✏️</button>
                    <button class="btn btn-danger btn-small" onclick="deleteTrade('${trade.id}')">🗑️</button>
                </div>
            </td>
        </tr>`;
    }).join('');
}

function updateStats() {
    const trades = getTrades();
    let winCount = 0, lossCount = 0, totalPnl = 0, mistakeCount = 0;
    
    trades.forEach(trade => {
        const pnl = calculatePnl(trade);
        if (pnl !== null) {
            totalPnl += pnl;
            if (pnl >= 0) winCount++;
            else lossCount++;
        }
        const analysis = analyzeMistake(trade);
        if (analysis.isMistake) mistakeCount++;
    });

    const closedTrades = winCount + lossCount;
    const winRate = closedTrades > 0 ? ((winCount / closedTrades) * 100).toFixed(1) : 0;
    
    document.getElementById('totalTrades').textContent = trades.length;
    document.getElementById('winTrades').textContent = winCount;
    document.getElementById('lossTrades').textContent = lossCount;
    
    const pnlEl = document.getElementById('totalPnl');
    pnlEl.textContent = `$${totalPnl.toFixed(2)}`;
    pnlEl.className = 'stat-value ' + (totalPnl >= 0 ? 'profit' : 'loss');
    
    document.getElementById('winRate').textContent = `${winRate}%`;
    document.getElementById('mistakeCount').textContent = mistakeCount;
}

// ==================== 交易操作 ====================
function openAddModal() {
    document.getElementById('modalTitle').textContent = '添加交易记录';
    document.getElementById('tradeForm').reset();
    document.getElementById('tradeId').value = '';
    
    // 设置默认时间为当前时间
    const now = new Date();
    const localISOTime = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    document.getElementById('buyTime').value = localISOTime;
    
    document.getElementById('tradeModal').classList.add('active');
}

function closeModal() {
    document.getElementById('tradeModal').classList.remove('active');
}

function saveTrade(event) {
    event.preventDefault();
    
    const trades = getTrades();
    const id = document.getElementById('tradeId').value;
    
    const tradeData = {
        id: id || generateId(),
        marketName: document.getElementById('marketName').value,
        direction: document.getElementById('direction').value,
        buyPrice: document.getElementById('buyPrice').value,
        quantity: document.getElementById('quantity').value,
        buyTime: document.getElementById('buyTime').value,
        sellPrice: document.getElementById('sellPrice').value || null,
        sellTime: document.getElementById('sellTime').value || null,
        buyKlineData: document.getElementById('buyKlineData').value || null,
        sellKlineData: document.getElementById('sellKlineData').value || null,
        notes: document.getElementById('notes').value,
        manualMistake: document.getElementById('manualMistake').checked,
        createdAt: new Date().toISOString()
    };

    if (id) {
        // 编辑现有交易
        const index = trades.findIndex(t => t.id === id);
        if (index !== -1) {
            tradeData.createdAt = trades[index].createdAt;
            trades[index] = tradeData;
        }
    } else {
        // 新增交易
        trades.push(tradeData);
    }

    saveTrades(trades);
    closeModal();
    renderTable();
    updateStats();
}

function editTrade(id) {
    const trades = getTrades();
    const trade = trades.find(t => t.id === id);
    if (!trade) return;

    document.getElementById('modalTitle').textContent = '编辑交易记录';
    document.getElementById('tradeId').value = trade.id;
    document.getElementById('marketName').value = trade.marketName;
    document.getElementById('direction').value = trade.direction;
    document.getElementById('buyPrice').value = trade.buyPrice;
    document.getElementById('quantity').value = trade.quantity;
    document.getElementById('buyTime').value = trade.buyTime;
    document.getElementById('sellPrice').value = trade.sellPrice || '';
    document.getElementById('sellTime').value = trade.sellTime || '';
    document.getElementById('buyKlineData').value = trade.buyKlineData || '';
    document.getElementById('sellKlineData').value = trade.sellKlineData || '';
    document.getElementById('notes').value = trade.notes || '';
    document.getElementById('manualMistake').checked = trade.manualMistake || false;

    document.getElementById('tradeModal').classList.add('active');
}

function deleteTrade(id) {
    if (!confirm('确定要删除这条交易记录吗？')) return;
    
    let trades = getTrades();
    trades = trades.filter(t => t.id !== id);
    saveTrades(trades);
    renderTable();
    updateStats();
}

// ==================== K线图 ====================
function viewChart(id) {
    const trades = getTrades();
    const trade = trades.find(t => t.id === id);
    if (!trade) return;

    document.getElementById('chartTitle').textContent = `K线走势 - ${truncate(trade.marketName, 30)}`;
    document.getElementById('chartModal').classList.add('active');

    // 清除旧图表
    document.getElementById('buyChart').innerHTML = '';
    document.getElementById('sellChart').innerHTML = '';

    // 渲染买入时K线
    if (trade.buyKlineData) {
        renderKlineChart('buyChart', trade.buyKlineData, parseFloat(trade.buyPrice), '买入价');
    } else {
        document.getElementById('buyChart').innerHTML = '<p style="text-align:center;padding:40px;color:#8b949e;">暂无买入时K线数据</p>';
    }

    // 渲染卖出时K线
    if (trade.sellKlineData) {
        renderKlineChart('sellChart', trade.sellKlineData, parseFloat(trade.sellPrice), '卖出价');
    } else {
        document.getElementById('sellChart').innerHTML = '<p style="text-align:center;padding:40px;color:#8b949e;">暂无卖出时K线数据</p>';
    }

    // 显示失误分析
    const analysis = analyzeMistake(trade);
    const analysisEl = document.getElementById('mistakeAnalysis');
    
    if (analysis.reasons.length > 0) {
        analysisEl.className = 'mistake-analysis';
        analysisEl.innerHTML = `
            <h4>⚠️ 失误分析</h4>
            <ul>${analysis.reasons.map(r => `<li>${r}</li>`).join('')}</ul>
        `;
    } else {
        analysisEl.className = 'mistake-analysis no-issues';
        analysisEl.innerHTML = `<h4>✅ 未检测到明显失误</h4><p style="color:#8b949e;margin-top:5px;">该交易操作正常</p>`;
    }
}

function renderKlineChart(containerId, dataStr, markerPrice, markerLabel) {
    const container = document.getElementById(containerId);
    const prices = dataStr.split(',').map(Number).filter(n => !isNaN(n));
    
    if (prices.length < 2) {
        container.innerHTML = '<p style="text-align:center;padding:40px;color:#8b949e;">数据不足，至少需要2个价格点</p>';
        return;
    }

    const chart = LightweightCharts.createChart(container, {
        width: container.clientWidth,
        height: 280,
        layout: {
            background: { color: '#21262d' },
            textColor: '#8b949e',
        },
        grid: {
            vertLines: { color: '#30363d' },
            horzLines: { color: '#30363d' },
        },
        crosshair: {
            mode: LightweightCharts.CrosshairMode.Normal,
        },
        rightPriceScale: {
            borderColor: '#30363d',
        },
        timeScale: {
            borderColor: '#30363d',
        },
    });

    // 使用线图展示价格走势
    const lineSeries = chart.addLineSeries({
        color: '#58a6ff',
        lineWidth: 2,
    });

    // 生成时间数据 (用序号作为时间)
    const baseTime = Math.floor(Date.now() / 1000) - prices.length * 3600;
    const lineData = prices.map((price, index) => ({
        time: baseTime + index * 3600,
        value: price,
    }));

    lineSeries.setData(lineData);

    // 添加标记线 (买入/卖出价)
    if (markerPrice && !isNaN(markerPrice)) {
        const priceLine = {
            price: markerPrice,
            color: '#d29922',
            lineWidth: 2,
            lineStyle: LightweightCharts.LineStyle.Dashed,
            axisLabelVisible: true,
            title: markerLabel,
        };
        lineSeries.createPriceLine(priceLine);
    }

    chart.timeScale().fitContent();

    // 响应式
    new ResizeObserver(entries => {
        for (let entry of entries) {
            chart.applyOptions({ width: entry.contentRect.width });
        }
    }).observe(container);
}

function closeChartModal() {
    document.getElementById('chartModal').classList.remove('active');
}

// ==================== 数据导入导出 ====================
function exportData() {
    const trades = getTrades();
    const dataStr = JSON.stringify(trades, null, 2);
    const blob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    
    const a = document.createElement('a');
    a.href = url;
    a.download = `polymarket_trades_${formatDate(new Date())}.json`;
    a.click();
    URL.revokeObjectURL(url);
}

function importData() {
    document.getElementById('importFile').click();
}

function handleImport(event) {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function(e) {
        try {
            const imported = JSON.parse(e.target.result);
            if (!Array.isArray(imported)) {
                alert('无效的数据格式');
                return;
            }
            
            const existing = getTrades();
            const existingIds = new Set(existing.map(t => t.id));
            let newCount = 0;
            
            imported.forEach(trade => {
                if (!existingIds.has(trade.id)) {
                    existing.push(trade);
                    newCount++;
                }
            });

            saveTrades(existing);
            renderTable();
            updateStats();
            alert(`成功导入 ${newCount} 条新交易记录`);
        } catch (err) {
            alert('导入失败: ' + err.message);
        }
    };
    reader.readAsText(file);
    event.target.value = ''; // 重置
}

// ==================== 工具函数 ====================
function formatDateTime(dateStr) {
    const d = new Date(dateStr);
    return `${d.getMonth()+1}/${d.getDate()} ${d.getHours().toString().padStart(2,'0')}:${d.getMinutes().toString().padStart(2,'0')}`;
}

function formatDate(d) {
    return `${d.getFullYear()}-${(d.getMonth()+1).toString().padStart(2,'0')}-${d.getDate().toString().padStart(2,'0')}`;
}

function truncate(str, maxLen) {
    if (!str) return '';
    return str.length > maxLen ? str.substring(0, maxLen) + '...' : str;
}

// ==================== 初始化 ====================
document.addEventListener('DOMContentLoaded', function() {
    renderTable();
    updateStats();
});

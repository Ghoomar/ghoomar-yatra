'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Search,
  Command,
  Keyboard,
  CornerDownLeft,
  ArrowRight,
  X,
  Plus,
  Globe,
  Zap,
} from 'lucide-react';
import { useI18n } from '@/lib/i18n/context';
import { useAppRole } from '@/components/layout/AppShell';
import {
  getActiveOverlayCount,
  isEventComposing,
  isTypingTarget,
  useModalKeyboard,
} from '@/lib/keyboard/modal-stack';
import { useListKeyboardNav } from '@/hooks/useListKeyboardNav';

type PaletteKind = 'action' | 'page';
type PaletteActionId = 'switch-language';

interface PaletteItem {
  id: string;
  kind: PaletteKind;
  href?: string;
  actionId?: PaletteActionId;
  titleKey: string;
  fallbackTitle: string;
  hiTitle: string;
  sectionKey: string;
  keywords: string;
  permission?: string | string[];
  adminOnly?: boolean;
  hideForGateStaff?: boolean;
  icon?: 'plus' | 'globe' | 'zap';
}

const SECTION_ORDER = [
  'navigation.sections.commandCenter',
  'navigation.sections.operations',
  'navigation.sections.finance',
  'navigation.sections.inventory',
  'navigation.sections.sops',
  'navigation.sections.people',
  'navigation.sections.uniforms',
  'navigation.sections.reports',
  'navigation.sections.system',
  'common.keyboard.sectionAccount',
] as const;

const PALETTE_ITEMS: PaletteItem[] = [
  // =========================================================================
  // QUICK ACTIONS (shown first when search query is empty)
  // =========================================================================
  {
    id: 'add-purchase',
    kind: 'action',
    icon: 'plus',
    href: '/finance/purchases?action=new',
    titleKey: 'purchases.bills.recordBill',
    fallbackTitle: 'Add Purchase Bill',
    hiTitle: 'खरीद बिल जोड़ें',
    sectionKey: 'navigation.sections.finance',
    keywords: 'new purchase bill entry invoice kharid bill बिल खरीद नया जोड़ें',
    permission: 'finance.purchases.edit',
  },
  {
    id: 'record-payment',
    kind: 'action',
    icon: 'zap',
    href: '/finance/purchases?action=payment',
    titleKey: 'common.keyboard.items.recordVendorPayment',
    fallbackTitle: 'Record Vendor Payment',
    hiTitle: 'वेंडर पेमेंट दर्ज करें',
    sectionKey: 'navigation.sections.finance',
    keywords: 'pay vendor payment settlement bhugtan पेमेंट भुगतान वेंडर देना',
    permission: 'finance.payments.edit',
  },
  {
    id: 'add-vendor',
    kind: 'action',
    icon: 'plus',
    href: '/finance/purchases?view=vendors&action=new-vendor',
    titleKey: 'common.keyboard.items.addVendor',
    fallbackTitle: 'Add Vendor',
    hiTitle: 'नया वेंडर जोड़ें',
    sectionKey: 'navigation.sections.finance',
    keywords: 'new supplier party vendor वेंडर सप्लायर पार्टी नया',
    permission: 'finance.vendors.edit',
  },
  {
    id: 'add-expense',
    kind: 'action',
    icon: 'plus',
    href: '/finance/expenses?action=new',
    titleKey: 'common.keyboard.items.addExpense',
    fallbackTitle: 'Add Expense',
    hiTitle: 'नया खर्च जोड़ें',
    sectionKey: 'navigation.sections.finance',
    keywords: 'new expense voucher kharch खर्च नया वाउचर',
    permission: 'finance.expenses',
  },
  {
    id: 'add-stock-item',
    kind: 'action',
    icon: 'plus',
    href: '/inventory?action=new-item',
    titleKey: 'common.keyboard.items.addStockItem',
    fallbackTitle: 'Add Stock Item',
    hiTitle: 'नया स्टॉक आइटम जोड़ें',
    sectionKey: 'navigation.sections.inventory',
    keywords: 'new item sku inventory saman स्टॉक आइटम सामान नया',
    permission: 'inventory.stock',
  },
  {
    id: 'add-staff',
    kind: 'action',
    icon: 'plus',
    href: '/people/employees?action=new',
    titleKey: 'common.keyboard.items.addStaff',
    fallbackTitle: 'Add Staff Member',
    hiTitle: 'नया स्टाफ जोड़ें',
    sectionKey: 'navigation.sections.people',
    keywords: 'new employee staff worker joining स्टाफ कर्मचारी नया',
    permission: 'people.employees',
  },
  {
    id: 'pay-salary',
    kind: 'action',
    icon: 'zap',
    href: '/people/financials?action=pay',
    titleKey: 'common.keyboard.items.paySalary',
    fallbackTitle: 'Pay Salary / Advance',
    hiTitle: 'सैलरी या एडवांस दें',
    sectionKey: 'navigation.sections.people',
    keywords: 'salary payout advance vetan tanakhwah सैलरी वेतन एडवांस भुगतान',
    permission: 'people.financials',
  },
  {
    id: 'issue-uniform',
    kind: 'action',
    icon: 'plus',
    href: '/uniforms?action=issue',
    titleKey: 'common.keyboard.items.issueUniform',
    fallbackTitle: 'Issue Uniform',
    hiTitle: 'यूनिफॉर्म दें',
    sectionKey: 'navigation.sections.uniforms',
    keywords: 'uniform shirt pant apron kapde यूनिफॉर्म शर्ट पैंट',
    permission: 'uniforms.ledger',
  },
  {
    id: 'shift-rules',
    kind: 'action',
    icon: 'zap',
    href: '/people/attendance?action=shifts',
    titleKey: 'common.keyboard.items.shiftRules',
    fallbackTitle: 'Shift Rules & Settings',
    hiTitle: 'शिफ्ट नियम',
    sectionKey: 'navigation.sections.people',
    keywords: 'shift timing grace rules config शिफ्ट समय नियम',
    permission: 'people.attendance',
  },
  {
    id: 'switch-language',
    kind: 'action',
    icon: 'globe',
    actionId: 'switch-language',
    titleKey: 'common.keyboard.switchLanguageToHi',
    fallbackTitle: 'Switch Language to हिंदी',
    hiTitle: 'भाषा English में बदलें',
    sectionKey: 'common.keyboard.sectionAccount',
    keywords: 'language hindi english bhasha translate भाषा हिंदी अंग्रेजी',
    hideForGateStaff: true,
  },

  // =========================================================================
  // PAGES & SUB-TABS (grouped by module section matching Sidebar order)
  // =========================================================================
  // Dashboard
  {
    id: 'dashboard',
    kind: 'page',
    href: '/dashboard',
    titleKey: 'navigation.items.dashboard',
    fallbackTitle: 'Dashboard',
    hiTitle: 'डैशबोर्ड',
    sectionKey: 'navigation.sections.commandCenter',
    keywords: 'home overview summary main होम डैशबोर्ड मुख्य',
    permission: 'dashboard.view',
  },

  // Operations
  {
    id: 'daily-ops',
    kind: 'page',
    href: '/operations/daily',
    titleKey: 'navigation.items.dailyOperations',
    fallbackTitle: 'Daily Operations',
    hiTitle: 'दैनिक काम',
    sectionKey: 'navigation.sections.operations',
    keywords: 'daily shift checklist handover roz ka kaam दैनिक काम चेकलिस्ट',
    permission: 'operations.daily',
  },
  {
    id: 'daily-sales',
    kind: 'page',
    href: '/finance/sales',
    titleKey: 'navigation.items.dailySales',
    fallbackTitle: 'Daily Sales',
    hiTitle: 'दैनिक सेल',
    sectionKey: 'navigation.sections.operations',
    keywords: 'pos petpooja bills revenue sale bikri बिक्री सेल बिल',
    permission: 'finance.sales',
  },
  {
    id: 'gate',
    kind: 'page',
    href: '/operations/gate',
    titleKey: 'navigation.items.gateCounter',
    fallbackTitle: 'Gate Counter',
    hiTitle: 'गेट काउंटर',
    sectionKey: 'navigation.sections.operations',
    keywords: 'visitors vehicles car bike rto footfall gadi गेट गाड़ी कार बाइक',
    permission: 'operations.gate',
  },
  {
    id: 'drivers',
    kind: 'page',
    href: '/operations/marketing/drivers',
    titleKey: 'marketing.drivers',
    fallbackTitle: 'Drivers',
    hiTitle: 'ड्राइवर',
    sectionKey: 'navigation.sections.operations',
    keywords: 'taxi driver marketing incentive commission ड्राइवर टैक्सी कमीशन',
    permission: ['marketing.view', 'marketing.manage'],
  },
  {
    id: 'drivers-report',
    kind: 'page',
    href: '/operations/marketing/drivers/report',
    titleKey: 'common.keyboard.items.driversReport',
    fallbackTitle: 'Drivers Report',
    hiTitle: 'ड्राइवर रिपोर्ट',
    sectionKey: 'navigation.sections.operations',
    keywords: 'taxi driver summary report ड्राइवर रिपोर्ट टैक्सी',
    permission: ['marketing.view', 'marketing.manage'],
  },

  // Finance
  {
    id: 'sales-forecast',
    kind: 'page',
    href: '/finance/sales?tab=forecast',
    titleKey: 'common.keyboard.items.salesForecast',
    fallbackTitle: 'Sales Forecast',
    hiTitle: 'बिक्री अनुमान',
    sectionKey: 'navigation.sections.finance',
    keywords: 'forecast prediction anuman sale अनुमान बिक्री',
    permission: 'finance.sales',
  },
  {
    id: 'sales-insights',
    kind: 'page',
    href: '/finance/sales?tab=insights',
    titleKey: 'common.keyboard.items.salesInsights',
    fallbackTitle: 'Sales Insights & Dues',
    hiTitle: 'सेल जांच और उधार',
    sectionKey: 'navigation.sections.finance',
    keywords: 'insights dues udhar discount reprint audit उधार जांच डिस्काउंट',
    permission: 'finance.sales',
  },
  {
    id: 'petpooja-import',
    kind: 'page',
    href: '/finance/sales?tab=import',
    titleKey: 'common.keyboard.items.petpoojaImport',
    fallbackTitle: 'Petpooja Import Hub',
    hiTitle: 'Petpooja फाइल अपलोड',
    sectionKey: 'navigation.sections.finance',
    keywords: 'upload import petpooja excel csv report अपलोड फाइल रिपोर्ट',
    permission: 'finance.sales',
  },
  {
    id: 'purchases',
    kind: 'page',
    href: '/finance/purchases',
    titleKey: 'navigation.items.purchases',
    fallbackTitle: 'Purchases',
    hiTitle: 'खरीद और बिल',
    sectionKey: 'navigation.sections.finance',
    keywords: 'bills invoices kharid saman खरीद बिल इनवॉइस',
    permission: 'finance.purchases',
  },
  {
    id: 'vendors',
    kind: 'page',
    href: '/finance/purchases?view=vendors',
    titleKey: 'common.keyboard.items.vendors',
    fallbackTitle: 'Vendors',
    hiTitle: 'वेंडर लिस्ट',
    sectionKey: 'navigation.sections.finance',
    keywords: 'supplier party vendor balance dukandar वेंडर सप्लायर पार्टी बकाया',
    permission: ['finance.purchases', 'finance.vendors'],
  },
  {
    id: 'purchase-requests',
    kind: 'page',
    href: '/finance/purchases?view=requests',
    titleKey: 'common.keyboard.items.purchaseRequests',
    fallbackTitle: 'Purchase Requests',
    hiTitle: 'सामान की डिमांड',
    sectionKey: 'navigation.sections.finance',
    keywords: 'demand request requisition order mang डिमांड मांग ऑर्डर',
    permission: 'finance.purchases',
  },
  {
    id: 'expenses',
    kind: 'page',
    href: '/finance/expenses',
    titleKey: 'navigation.items.expenses',
    fallbackTitle: 'Expenses',
    hiTitle: 'खर्च',
    sectionKey: 'navigation.sections.finance',
    keywords: 'expense kharch overhead voucher cash खर्च वाउचर',
    permission: 'finance.expenses',
  },
  {
    id: 'utilities',
    kind: 'page',
    href: '/finance/utilities',
    titleKey: 'navigation.items.utilities',
    fallbackTitle: 'Utilities & Fuel',
    hiTitle: 'बिजली, डीजल और गैस',
    sectionKey: 'navigation.sections.finance',
    keywords: 'electricity bijli uppcl diesel generator lpg gas बिजली डीजल गैस',
    permission: 'finance.utilities',
  },
  {
    id: 'electricity-readings',
    kind: 'page',
    href: '/finance/utilities?tab=electricity&subtab=readings',
    titleKey: 'common.keyboard.items.electricityReadings',
    fallbackTitle: 'Electricity Readings',
    hiTitle: 'बिजली मीटर रीडिंग',
    sectionKey: 'navigation.sections.finance',
    keywords: 'bijli meter reading kvah kwh बिजली मीटर रीडिंग',
    permission: 'finance.utilities',
  },
  {
    id: 'electricity-bills',
    kind: 'page',
    href: '/finance/utilities?tab=electricity&subtab=bills',
    titleKey: 'common.keyboard.items.electricityBills',
    fallbackTitle: 'Monthly Electricity Bills',
    hiTitle: 'मासिक बिजली बिल',
    sectionKey: 'navigation.sections.finance',
    keywords: 'bijli bill uppcl monthly बिजली बिल',
    permission: 'finance.utilities',
  },
  {
    id: 'generator-diesel',
    kind: 'page',
    href: '/finance/utilities?tab=diesel',
    titleKey: 'common.keyboard.items.generatorDiesel',
    fallbackTitle: 'Generator & Diesel',
    hiTitle: 'जनरेटर और डीजल',
    sectionKey: 'navigation.sections.finance',
    keywords: 'dg generator diesel fuel log refill डीजल जनरेटर',
    permission: 'finance.utilities',
  },
  {
    id: 'kitchen-lpg',
    kind: 'page',
    href: '/finance/utilities?tab=lpg',
    titleKey: 'common.keyboard.items.kitchenLpg',
    fallbackTitle: 'Kitchen LPG Gas',
    hiTitle: 'किचन गैस (LPG)',
    sectionKey: 'navigation.sections.finance',
    keywords: 'lpg gas cylinder tank kitchen गैस सिलेंडर',
    permission: 'finance.utilities',
  },
  {
    id: 'profitability',
    kind: 'page',
    href: '/finance/profitability',
    titleKey: 'navigation.items.profitability',
    fallbackTitle: 'Daily Profit & Loss',
    hiTitle: 'दैनिक मुनाफ़ा-नुकसान',
    sectionKey: 'navigation.sections.finance',
    keywords: 'pnl profit loss munafa nuksan closing मुनाफ़ा नुकसान लाभ हानि',
    permission: 'finance.profitability',
  },

  // Store & Stock
  {
    id: 'inventory',
    kind: 'page',
    href: '/inventory',
    titleKey: 'navigation.items.inventoryAndAssets',
    fallbackTitle: 'Inventory & Assets',
    hiTitle: 'स्टॉक और एसेट्स',
    sectionKey: 'navigation.sections.inventory',
    keywords: 'stock items catalog store saman स्टॉक सामान स्टोर',
    permission: ['inventory.stock', 'inventory.assets'],
  },
  {
    id: 'physical-assets',
    kind: 'page',
    href: '/inventory?tab=assets',
    titleKey: 'common.keyboard.items.physicalAssets',
    fallbackTitle: 'Physical Assets',
    hiTitle: 'संपत्ति और सामान (Assets)',
    sectionKey: 'navigation.sections.inventory',
    keywords: 'assets crockery utensils furniture equipment एसेट्स बर्तन फर्नीचर',
    permission: 'inventory.assets',
  },
  {
    id: 'stock-movements',
    kind: 'page',
    href: '/inventory?tab=movements',
    titleKey: 'common.keyboard.items.stockMovements',
    fallbackTitle: 'Stock Movements',
    hiTitle: 'स्टॉक आना-जाना',
    sectionKey: 'navigation.sections.inventory',
    keywords: 'ledger movements in out history स्टॉक आना जाना इतिहास',
    permission: 'inventory.stock',
  },
  {
    id: 'stock-variance',
    kind: 'page',
    href: '/inventory?tab=variance',
    titleKey: 'common.keyboard.items.stockVariance',
    fallbackTitle: 'Stock Variance',
    hiTitle: 'स्टॉक का अंतर',
    sectionKey: 'navigation.sections.inventory',
    keywords: 'variance difference shortage wastage अंतर कमी स्टॉक',
    permission: ['sops.costing.view', 'reports.view', 'finance.profitability', 'admin.manage'],
  },
  {
    id: 'issues',
    kind: 'page',
    href: '/inventory/issues',
    titleKey: 'navigation.items.storeIssues',
    fallbackTitle: 'Store Issues',
    hiTitle: 'स्टोर से सामान देना',
    sectionKey: 'navigation.sections.inventory',
    keywords: 'nikasi store issue kitchen निकासी सामान देना स्टोर',
    permission: 'inventory.issues',
  },
  {
    id: 'transfer-stock',
    kind: 'page',
    href: '/inventory/issues?tab=transfer',
    titleKey: 'common.keyboard.items.transferStock',
    fallbackTitle: 'Transfer Stock',
    hiTitle: 'स्टोर ट्रांसफर',
    sectionKey: 'navigation.sections.inventory',
    keywords: 'transfer move location shift ट्रांसफर सामान भेजना',
    permission: 'inventory.issues',
  },
  {
    id: 'log-wastage',
    kind: 'page',
    href: '/inventory/issues?tab=wastage',
    titleKey: 'common.keyboard.items.logWastage',
    fallbackTitle: 'Log Wastage',
    hiTitle: 'खराब या बर्बाद सामान',
    sectionKey: 'navigation.sections.inventory',
    keywords: 'wastage spoilage kharab barbad नुकसान खराब बर्बाद',
    permission: 'inventory.issues',
  },
  {
    id: 'count',
    kind: 'page',
    href: '/inventory/count',
    titleKey: 'navigation.items.physicalCount',
    fallbackTitle: 'Stock Count',
    hiTitle: 'स्टॉक गिनती',
    sectionKey: 'navigation.sections.inventory',
    keywords: 'month end closing stock audit ginti गिनती क्लोजिंग स्टॉक',
    permission: 'inventory.count',
  },
  {
    id: 'spot-weekly-count',
    kind: 'page',
    href: '/inventory/count?mode=periodic',
    titleKey: 'common.keyboard.items.spotWeeklyCount',
    fallbackTitle: 'Spot / Weekly Count',
    hiTitle: 'बीच की गिनती',
    sectionKey: 'navigation.sections.inventory',
    keywords: 'spot weekly periodic count ginti बीच की गिनती साप्ताहिक',
    permission: 'inventory.count',
  },

  // Menu & Recipes
  {
    id: 'menu',
    kind: 'page',
    href: '/sops/menu',
    titleKey: 'navigation.items.menuMaster',
    fallbackTitle: 'Menu Master',
    hiTitle: 'मेन्यू मास्टर',
    sectionKey: 'navigation.sections.sops',
    keywords: 'menu dishes costing prices khana मेन्यू डिश रेट लागत',
    permission: 'sops.menu.view',
  },
  {
    id: 'menu-profit-matrix',
    kind: 'page',
    href: '/sops/menu?tab=matrix',
    titleKey: 'common.keyboard.items.menuProfitMatrix',
    fallbackTitle: 'Menu Profit Matrix',
    hiTitle: 'मुनाफ़ा मैट्रिक्स',
    sectionKey: 'navigation.sections.sops',
    keywords: 'matrix star plowhorse puzzle dog margin मुनाफ़ा मैट्रिक्स',
    permission: 'sops.menu.view',
  },
  {
    id: 'recipes',
    kind: 'page',
    href: '/sops/recipes',
    titleKey: 'navigation.items.recipeBook',
    fallbackTitle: 'Recipe Book',
    hiTitle: 'रेसिपी बुक',
    sectionKey: 'navigation.sections.sops',
    keywords: 'recipe bom ingredients formulation रेसिपी बनाने का तरीका',
    permission: 'sops.recipes.view',
  },

  // Staff & Attendance
  {
    id: 'employees',
    kind: 'page',
    href: '/people/employees',
    titleKey: 'navigation.items.staffDirectory',
    fallbackTitle: 'Staff List',
    hiTitle: 'स्टाफ लिस्ट',
    sectionKey: 'navigation.sections.people',
    keywords: 'employees directory hr worker karmchari स्टाफ कर्मचारी',
    permission: 'people.employees',
  },
  {
    id: 'attendance',
    kind: 'page',
    href: '/people/attendance',
    titleKey: 'navigation.items.attendance',
    fallbackTitle: 'Attendance',
    hiTitle: 'हाज़िरी',
    sectionKey: 'navigation.sections.people',
    keywords: 'hajiri attendo punch monthly overview हाज़िरी पंच',
    permission: 'people.attendance',
  },
  {
    id: 'daily-attendance',
    kind: 'page',
    href: '/people/attendance?view=daily',
    titleKey: 'common.keyboard.items.dailyAttendance',
    fallbackTitle: 'Daily Attendance',
    hiTitle: 'रोज़ की हाज़िरी',
    sectionKey: 'navigation.sections.people',
    keywords: 'today daily hajiri present absent रोज़ की हाज़िरी आज',
    permission: 'people.attendance',
  },
  {
    id: 'shift-monitoring',
    kind: 'page',
    href: '/people/attendance?view=monitoring',
    titleKey: 'common.keyboard.items.shiftMonitoring',
    fallbackTitle: 'Shift Monitoring',
    hiTitle: 'शिफ्ट और समय जांच',
    sectionKey: 'navigation.sections.people',
    keywords: 'late early shift timing monitoring शिफ्ट समय लेट',
    permission: 'people.attendance',
  },
  {
    id: 'financials',
    kind: 'page',
    href: '/people/financials',
    titleKey: 'navigation.items.staffFinancials',
    fallbackTitle: 'Salary & Advances',
    hiTitle: 'सैलरी और एडवांस',
    sectionKey: 'navigation.sections.people',
    keywords: 'salary advance vetan tanakhwah ledger सैलरी वेतन एडवांस',
    permission: 'people.financials',
  },
  {
    id: 'multi-month-salary',
    kind: 'page',
    href: '/people/financials?view=multiMonth',
    titleKey: 'common.keyboard.items.multiMonthSalary',
    fallbackTitle: 'Multi-Month Salary Summary',
    hiTitle: 'कई महीनों की सैलरी',
    sectionKey: 'navigation.sections.people',
    keywords: 'multi month salary register pending कई महीनों की सैलरी',
    permission: 'people.financials',
  },
  {
    id: 'tips',
    kind: 'page',
    href: '/people/tips',
    titleKey: 'navigation.items.tips',
    fallbackTitle: 'Tips',
    hiTitle: 'टिप',
    sectionKey: 'navigation.sections.people',
    keywords: 'tips cash bakshish टिप बख्शीश',
    permission: 'people.tips',
  },

  // Uniforms
  {
    id: 'uniforms',
    kind: 'page',
    href: '/uniforms',
    titleKey: 'navigation.items.uniforms',
    fallbackTitle: 'Uniforms',
    hiTitle: 'यूनिफॉर्म',
    sectionKey: 'navigation.sections.uniforms',
    keywords: 'shirt pant apron kapde issue return यूनिफॉर्म कपड़े',
    permission: 'uniforms.ledger',
  },

  // Reports
  {
    id: 'reports',
    kind: 'page',
    href: '/reports',
    titleKey: 'navigation.items.reports',
    fallbackTitle: 'Reports',
    hiTitle: 'रिपोर्ट',
    sectionKey: 'navigation.sections.reports',
    keywords: 'analytics reports footfall sales रिपोर्ट',
    permission: 'reports.view',
  },
  {
    id: 'stock-report',
    kind: 'page',
    href: '/reports?tab=inventory',
    titleKey: 'common.keyboard.items.stockReport',
    fallbackTitle: 'Stock Report',
    hiTitle: 'स्टॉक रिपोर्ट',
    sectionKey: 'navigation.sections.reports',
    keywords: 'inventory stock report स्टॉक रिपोर्ट',
    permission: 'reports.view',
  },
  {
    id: 'vendor-report',
    kind: 'page',
    href: '/reports?tab=vendors',
    titleKey: 'common.keyboard.items.vendorReport',
    fallbackTitle: 'Vendor Report',
    hiTitle: 'वेंडर रिपोर्ट',
    sectionKey: 'navigation.sections.reports',
    keywords: 'vendor supplier purchase report वेंडर रिपोर्ट',
    permission: 'reports.view',
  },
  {
    id: 'month-end-summary',
    kind: 'page',
    href: '/reports?tab=month-end-summary',
    titleKey: 'reports.tabs.monthEndSummary',
    fallbackTitle: 'Month-End Summary',
    hiTitle: 'महीने का सारांश',
    sectionKey: 'navigation.sections.reports',
    keywords: 'month end summary accounts closing महीने का सारांश',
    permission: 'reports.view',
  },

  // Settings / Admin (Admin-only)
  {
    id: 'admin',
    kind: 'page',
    href: '/admin',
    titleKey: 'navigation.items.settings',
    fallbackTitle: 'Settings',
    hiTitle: 'सेटिंग्स',
    sectionKey: 'navigation.sections.system',
    keywords: 'settings admin config सेटिंग्स एडमिन',
    permission: 'admin.manage',
    adminOnly: true,
  },
  {
    id: 'admin-menu-master',
    kind: 'page',
    href: '/admin?tab=menu_master',
    titleKey: 'common.keyboard.items.adminMenuMaster',
    fallbackTitle: 'Menu Master (Categories)',
    hiTitle: 'मेन्यू मास्टर (कैटेगरी)',
    sectionKey: 'navigation.sections.system',
    keywords: 'menu categories colors parent मेन्यू कैटेगरी रंग',
    permission: 'admin.manage',
    adminOnly: true,
  },
  {
    id: 'admin-masters',
    kind: 'page',
    href: '/admin?tab=masters',
    titleKey: 'common.keyboard.items.adminMasterLists',
    fallbackTitle: 'Master Lists',
    hiTitle: 'मास्टर लिस्ट',
    sectionKey: 'navigation.sections.system',
    keywords: 'departments teams units payment methods locations rto मास्टर लिस्ट',
    permission: 'admin.manage',
    adminOnly: true,
  },
  {
    id: 'admin-cost-rules',
    kind: 'page',
    href: '/admin?tab=cost_rules',
    titleKey: 'common.keyboard.items.adminCostRules',
    fallbackTitle: 'Cost Rules',
    hiTitle: 'खर्च के नियम',
    sectionKey: 'navigation.sections.system',
    keywords: 'rent investor cost rules खर्च नियम',
    permission: 'admin.manage',
    adminOnly: true,
  },
  {
    id: 'admin-targets',
    kind: 'page',
    href: '/admin?tab=targets',
    titleKey: 'common.keyboard.items.adminTargets',
    fallbackTitle: 'Daily & Break-Even Targets',
    hiTitle: 'दैनिक व ब्रेक-ईवन टारगेट',
    sectionKey: 'navigation.sections.system',
    keywords: 'target break even goal टारगेट लक्ष्य',
    permission: 'admin.manage',
    adminOnly: true,
  },
  {
    id: 'admin-users',
    kind: 'page',
    href: '/admin?tab=users',
    titleKey: 'common.keyboard.items.adminUsers',
    fallbackTitle: 'Users & Roles',
    hiTitle: 'यूज़र और रोल',
    sectionKey: 'navigation.sections.system',
    keywords: 'users roles permissions password login यूज़र रोल',
    permission: 'admin.manage',
    adminOnly: true,
  },
  {
    id: 'admin-audit',
    kind: 'page',
    href: '/admin?tab=audit',
    titleKey: 'common.keyboard.items.adminAudit',
    fallbackTitle: 'Audit Log',
    hiTitle: 'बदलाव का रिकॉर्ड',
    sectionKey: 'navigation.sections.system',
    keywords: 'audit history log changes बदलाव रिकॉर्ड इतिहास',
    permission: 'admin.manage',
    adminOnly: true,
  },

  // Account
  {
    id: 'my-account',
    kind: 'page',
    href: '/account',
    titleKey: 'navigation.items.myAccount',
    fallbackTitle: 'My Account',
    hiTitle: 'मेरा अकाउंट',
    sectionKey: 'common.keyboard.sectionAccount',
    keywords: 'profile password passkey account मेरा अकाउंट पासवर्ड',
    hideForGateStaff: true,
  },
];

function safeTranslate(
  t: (path: string, params?: Record<string, string | number | null | undefined>) => string,
  key: string,
  fallback: string
): string {
  const val = t(key);
  if (!val || val === key || val.startsWith('[MISSING:')) return fallback;
  return val;
}

export function focusPageSearchInput(): boolean {
  if (typeof document === 'undefined') return false;
  const selectors = [
    'main input[data-kbd-search="true"]',
    'main input[type="search"]',
    'main input[type="text"][placeholder*="search" i]',
    'main input[type="text"][placeholder*="खोजें" i]',
    'main input[type="text"][placeholder*="फिल्टर" i]',
    'main input[placeholder*="Filter" i]',
  ];
  for (const sel of selectors) {
    const candidates = Array.from(document.querySelectorAll<HTMLInputElement>(sel));
    const visible = candidates.find(
      (el) => !el.disabled && (el.offsetParent !== null || el.getClientRects().length > 0)
    );
    if (visible) {
      visible.focus();
      visible.select?.();
      return true;
    }
  }
  return false;
}

export function shouldTriggerShortcutKey(
  e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'isComposing' | 'keyCode' | 'target'>,
  overlayCount: number
): 'palette' | 'help' | 'search' | null {
  if (isEventComposing(e)) return null;

  const lower = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && !e.altKey && lower === 'k') {
    return 'palette';
  }
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === '/') {
    return 'help';
  }

  if (e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) {
    return null;
  }

  if (e.key === '?') {
    return 'help';
  }
  if (e.key === '/' && overlayCount === 0) {
    return 'search';
  }
  return null;
}

interface ResolvedPaletteItem extends PaletteItem {
  displayTitle: string;
  sectionLabel: string;
  titleSearchBlob: string;
  fullSearchBlob: string;
}

interface PaletteGroup {
  key: string;
  label: string;
  isQuickActions?: boolean;
  items: ResolvedPaletteItem[];
}

export function CommandPalette() {
  const { t, locale, setLocale } = useI18n();
  const { hasPermission, role, actualRole } = useAppRole();
  const router = useRouter();

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [query, setQuery] = useState('');

  const paletteRef = useRef<HTMLDivElement>(null);
  const helpRef = useRef<HTMLDivElement>(null);

  useModalKeyboard(paletteOpen, () => setPaletteOpen(false), { containerRef: paletteRef });
  useModalKeyboard(helpOpen, () => setHelpOpen(false), { containerRef: helpRef });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const action = shouldTriggerShortcutKey(e, getActiveOverlayCount());
      if (action === 'palette') {
        e.preventDefault();
        setHelpOpen(false);
        setPaletteOpen((v) => !v);
        setQuery('');
      } else if (action === 'help') {
        e.preventDefault();
        setPaletteOpen(false);
        setHelpOpen((v) => !v);
      } else if (action === 'search') {
        if (focusPageSearchInput()) {
          e.preventDefault();
        }
      }
    };

    const onOpenPalette = () => {
      setHelpOpen(false);
      setQuery('');
      setPaletteOpen(true);
    };
    const onOpenHelp = () => {
      setPaletteOpen(false);
      setHelpOpen(true);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('yatra:open-command-palette', onOpenPalette);
    window.addEventListener('yatra:open-shortcuts-help', onOpenHelp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('yatra:open-command-palette', onOpenPalette);
      window.removeEventListener('yatra:open-shortcuts-help', onOpenHelp);
    };
  }, []);

  const permittedItems = useMemo<ResolvedPaletteItem[]>(() => {
    return PALETTE_ITEMS.filter((item) => {
      if (item.hideForGateStaff && actualRole === 'Gate Staff') return false;
      if (item.adminOnly && role !== 'Admin' && !hasPermission('admin.manage')) return false;
      if (!item.permission) return true;
      if (Array.isArray(item.permission)) {
        return item.permission.some((p) => hasPermission(p));
      }
      return hasPermission(item.permission);
    }).map((item) => {
      const effectiveKey =
        item.actionId === 'switch-language'
          ? locale === 'hi'
            ? 'common.keyboard.switchLanguageToEn'
            : 'common.keyboard.switchLanguageToHi'
          : item.titleKey;
      const fallback = locale === 'hi' ? item.hiTitle : item.fallbackTitle;
      const title = safeTranslate(t, effectiveKey, fallback);
      const section = safeTranslate(t, item.sectionKey, '');
      return {
        ...item,
        displayTitle: title,
        sectionLabel: section,
        titleSearchBlob: `${title} ${item.fallbackTitle} ${item.hiTitle}`.toLowerCase(),
        fullSearchBlob: `${title} ${item.fallbackTitle} ${item.hiTitle} ${item.keywords} ${section} ${item.href || ''}`.toLowerCase(),
      };
    });
  }, [hasPermission, role, actualRole, t, locale]);

  const { groups, flatItems } = useMemo<{
    groups: PaletteGroup[];
    flatItems: ResolvedPaletteItem[];
  }>(() => {
    const q = query.trim().toLowerCase();

    if (!q) {
      const quickActions = permittedItems.filter((i) => i.kind === 'action');
      const pages = permittedItems.filter((i) => i.kind === 'page');
      const builtGroups: PaletteGroup[] = [];

      if (quickActions.length > 0) {
        builtGroups.push({
          key: '__quick_actions__',
          label: safeTranslate(t, 'common.keyboard.quickActionsGroup', locale === 'hi' ? 'जल्दी काम' : 'Quick Actions'),
          isQuickActions: true,
          items: quickActions,
        });
      }

      for (const secKey of SECTION_ORDER) {
        const secItems = pages.filter((i) => i.sectionKey === secKey);
        if (secItems.length > 0) {
          builtGroups.push({
            key: secKey,
            label: secItems[0].sectionLabel || secKey,
            items: secItems,
          });
        }
      }

      return {
        groups: builtGroups,
        flatItems: builtGroups.flatMap((g) => g.items),
      };
    }

    const tokens = q.split(/\s+/).filter(Boolean);
    const ranked = permittedItems
      .filter((item) => tokens.every((tok) => item.fullSearchBlob.includes(tok)))
      .map((item) => {
        const displayLower = item.displayTitle.toLowerCase();
        const fbLower = item.fallbackTitle.toLowerCase();
        const hiLower = item.hiTitle.toLowerCase();
        let score = 0;
        if (displayLower === q || fbLower === q || hiLower === q) score += 100;
        else if (displayLower.startsWith(q) || fbLower.startsWith(q) || hiLower.startsWith(q)) score += 60;
        else if (item.titleSearchBlob.includes(q)) score += 40;
        else if (tokens.every((tok) => item.titleSearchBlob.includes(tok))) score += 25;
        if (item.kind === 'action') score += 5;
        return { item, score };
      })
      .sort((a, b) => b.score - a.score);

    const sorted = ranked.map((r) => r.item);
    return {
      groups: sorted.length > 0 ? [{ key: '__search__', label: '', items: sorted }] : [],
      flatItems: sorted,
    };
  }, [permittedItems, query, t, locale]);

  const executeItem = (picked: ResolvedPaletteItem) => {
    setPaletteOpen(false);
    if (picked.actionId === 'switch-language') {
      void setLocale(locale === 'hi' ? 'en' : 'hi');
      return;
    }
    if (picked.href) {
      router.push(picked.href);
    }
  };

  const { highlightedIndex, setHighlightedIndex, listContainerRef, handleKeyDown } = useListKeyboardNav({
    itemCount: flatItems.length,
    isOpen: paletteOpen,
    onSelect: (idx) => {
      const picked = flatItems[idx];
      if (picked) executeItem(picked);
    },
  });

  const renderItemIcon = (item: ResolvedPaletteItem, isHighlighted: boolean) => {
    if (item.kind !== 'action') return null;
    const cls = `h-3.5 w-3.5 shrink-0 ${isHighlighted ? 'text-amber-700' : 'text-amber-600'}`;
    if (item.icon === 'globe') return <Globe className={cls} />;
    if (item.icon === 'zap') return <Zap className={cls} />;
    return <Plus className={cls} />;
  };

  const actionBadgeText = safeTranslate(t, 'common.keyboard.actionBadge', locale === 'hi' ? 'काम' : 'Action');

  const shortcutRows = [
    { keys: 'Ctrl+K / ⌘K', desc: t('common.keyboard.commandPalette') },
    { keys: '/', desc: t('common.keyboard.focusSearch') },
    { keys: '? or Ctrl+/', desc: t('common.keyboard.shortcutsOverlay') },
    { keys: 'Esc', desc: t('common.keyboard.closeOverlay') },
    { keys: '↑ / ↓', desc: t('common.keyboard.navigateList') },
    { keys: 'Enter', desc: t('common.keyboard.selectHighlighted') },
    { keys: '← / →', desc: t('common.keyboard.switchTabs') },
    { keys: 'Ctrl+Enter / ⌘↵', desc: t('common.keyboard.submitForm') },
    {
      keys: safeTranslate(t, 'common.keyboard.enterBillLineKey', locale === 'hi' ? 'Enter (बिल लाइन)' : 'Enter (Bill Line)'),
      desc: t('common.keyboard.quickAddPurchaseItem'),
    },
  ];

  let runningIndex = -1;

  return (
    <>
      {paletteOpen && (
        <div
          ref={paletteRef}
          role="dialog"
          aria-modal="true"
          aria-label={t('common.keyboard.quickJump')}
          className="fixed inset-0 z-90 flex items-start justify-center bg-black/55 pt-[8vh] sm:pt-[10vh] px-3 backdrop-blur-[1px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setPaletteOpen(false);
          }}
        >
          <div className="w-full max-w-lg rounded-2xl border border-stone-200 bg-white shadow-2xl overflow-hidden flex flex-col max-h-[78vh]">
            <div className="flex items-center gap-2.5 border-b border-stone-200 bg-stone-50 px-3.5 py-2.5">
              <Search className="h-4 w-4 text-amber-600 shrink-0" />
              <input
                type="search"
                role="searchbox"
                name="yatra-filter-query"
                inputMode="search"
                enterKeyHint="search"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                data-lpignore="true"
                data-1p-ignore="true"
                data-bwignore="true"
                data-form-type="other"
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={t('common.keyboard.searchModulesPlaceholder')}
                className="w-full bg-transparent text-sm text-stone-900 placeholder:text-stone-400 focus:outline-none"
              />
              <kbd className="hidden sm:inline-flex items-center rounded border border-stone-300 bg-white px-1.5 py-0.5 text-[10px] font-mono text-stone-500">
                Esc
              </kbd>
              <button
                type="button"
                aria-label={t('common.close')}
                onClick={() => setPaletteOpen(false)}
                className="rounded-md p-1 text-stone-400 hover:text-stone-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div ref={listContainerRef} className="flex-1 overflow-y-auto p-1.5 space-y-2">
              {flatItems.length === 0 ? (
                <div className="py-8 text-center text-xs text-stone-500">
                  {t('common.keyboard.noMatchingModules')}
                </div>
              ) : (
                groups.map((group) => (
                  <div key={group.key} className="space-y-0.5">
                    {group.label && (
                      <div className="px-3 pt-1.5 pb-1 text-[10px] font-bold uppercase tracking-wider text-stone-400">
                        {group.label}
                      </div>
                    )}
                    {group.items.map((item) => {
                      runningIndex += 1;
                      const idx = runningIndex;
                      const isHighlighted = idx === highlightedIndex;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          data-kbd-index={idx}
                          onMouseEnter={() => setHighlightedIndex(idx)}
                          onClick={() => executeItem(item)}
                          className={`w-full flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-left transition-colors ${
                            isHighlighted
                              ? 'bg-amber-50 text-amber-950 ring-1 ring-inset ring-amber-400'
                              : 'text-stone-800 hover:bg-stone-50'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            {renderItemIcon(item, isHighlighted)}
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="text-sm font-semibold truncate">{item.displayTitle}</span>
                                {item.kind === 'action' && (
                                  <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-amber-800">
                                    {actionBadgeText}
                                  </span>
                                )}
                              </div>
                              {query.trim() && item.sectionLabel && (
                                <div className="text-[11px] text-stone-500 truncate">{item.sectionLabel}</div>
                              )}
                            </div>
                          </div>
                          <span className="flex items-center gap-1 text-[11px] font-mono text-stone-400 shrink-0">
                            {isHighlighted ? (
                              <CornerDownLeft className="h-3.5 w-3.5 text-amber-700" />
                            ) : (
                              <ArrowRight className="h-3.5 w-3.5" />
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>

            <div className="flex items-center justify-between border-t border-stone-100 bg-stone-50 px-3.5 py-2 text-[11px] text-stone-500">
              <span className="flex items-center gap-1.5">
                <Command className="h-3 w-3 text-amber-600" />
                {t('common.keyboard.quickJump')}
              </span>
              <button
                type="button"
                onClick={() => {
                  setPaletteOpen(false);
                  setHelpOpen(true);
                }}
                className="font-semibold text-amber-700 hover:underline cursor-pointer"
              >
                {t('common.keyboard.shortcutsHelp')}
              </button>
            </div>
          </div>
        </div>
      )}

      {helpOpen && (
        <div
          ref={helpRef}
          role="dialog"
          aria-modal="true"
          aria-label={t('common.keyboard.shortcutsTitle')}
          className="fixed inset-0 z-90 flex items-center justify-center bg-black/55 p-3 backdrop-blur-[1px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setHelpOpen(false);
          }}
        >
          <div className="w-full max-w-lg rounded-2xl border border-stone-200 bg-white shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-stone-200 bg-stone-50 px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <Keyboard className="h-5 w-5 text-amber-600" />
                <div>
                  <h2 className="text-sm font-bold text-stone-900">{t('common.keyboard.shortcutsTitle')}</h2>
                  <p className="text-[11px] text-stone-500">{t('common.keyboard.shortcutsSubtitle')}</p>
                </div>
              </div>
              <button
                type="button"
                aria-label={t('common.close')}
                onClick={() => setHelpOpen(false)}
                className="rounded-lg p-1.5 text-stone-400 hover:text-stone-700 hover:bg-stone-200/70"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="divide-y divide-stone-100 px-5 py-2 max-h-[65vh] overflow-y-auto">
              {shortcutRows.map((row) => (
                <div key={row.keys} className="flex items-center justify-between gap-4 py-2.5 text-xs">
                  <span className="text-stone-700 font-medium">{row.desc}</span>
                  <kbd className="shrink-0 rounded-md border border-stone-300 bg-stone-100 px-2 py-1 font-mono text-[11px] font-semibold text-stone-800">
                    {row.keys}
                  </kbd>
                </div>
              ))}
            </div>

            <div className="border-t border-stone-100 bg-amber-50/60 px-5 py-2.5 text-[11px] text-amber-900">
              {t('common.keyboard.footerTip')}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * Reusable Bilingual Master-Data Hindi Suggestion Engine
 * 
 * Provides deterministic, high-quality, operational Hindi / familiar Devanagari suggestions
 * for controlled master data (menu items, categories, inventory, units, roles, locations)
 * while preserving proper names (vendors, customers, staff persons) and identifiers verbatim.
 */

export type MasterEntityType =
  | 'general'
  | 'menu_item'
  | 'recipe'
  | 'category'
  | 'vendor_category'
  | 'inventory_item'
  | 'vendor'
  | 'person'
  | 'role'
  | 'unit'
  | 'location'
  | 'cost_rule'
  | 'department'
  | 'expense_category';

export interface HindiSuggestionResult {
  suggestion: string;
  isTransliterated: boolean;
  confidence: 'high' | 'medium' | 'verbatim';
}

// 1. Authoritative Compound Phrases (Exact Case-Insensitive Match)
const EXACT_PHRASE_DICTIONARY: Record<string, string> = {
  // Menu Master Categories
  'all day breakfast': 'ऑल डे नाश्ता',
  'main course': 'मुख्य भोजन',
  'chinese': 'चाइनीज़',
  'beverages': 'बेवरेज',
  'indian': 'भारतीय भोजन',
  'indian meals': 'भारतीय भोजन',
  'italian': 'इटालियन',
  'rajasthani': 'राजस्थानी',
  'soya specials': 'सोया स्पेशल',
  'soya chaap special': 'सोया स्पेशल',
  'chinese starters': 'चाइनीज़ स्टार्टर्स',
  'chinese main course': 'चाइनीज़ मेन कोर्स',
  'chinese noodles & rice': 'चाइनीज़ नूडल्स और राइस',
  'classic beverages': 'क्लासिक बेवरेज',
  'classic sandwiches': 'क्लासिक सैंडविच',
  'parantha favourites': 'पसंदीदा परांठे',
  'paneer preprations': 'पनीर स्पेशल',
  'subziyon ki bahaar': 'सब्ज़ियों की बहार',
  'rajasthani specialities': 'राजस्थानी खासियतें',
  'rajasthani specilities': 'राजस्थानी खासियतें',
  'soya specials starters': 'सोया स्पेशल स्टार्टर्स',
  'soya specials main course': 'सोया स्पेशल मेन कोर्स',
  'fine dine': 'डाइनिंग',
  'snacks & stalls': 'स्नैक्स और स्टॉल',
  'paid activities': 'पेड गतिविधियां',

  // Inventory & Vendor Categories
  'cooking oils & ghee': 'कुकिंग ऑयल और घी',
  'dairy & paneer': 'डेयरी और पनीर',
  'fresh vegetables': 'ताज़ी सब्ज़ियाँ',
  'grains & grocery': 'अनाज और किराना',
  'cutlery & crockery': 'कटलरी और क्रॉकरी',
  'fuel & generator': 'ईंधन और जनरेटर',
  'fuel & lpg': 'ईंधन और एलपीजी',
  'staff uniforms': 'स्टाफ यूनिफॉर्म',
  'stationary': 'स्टेशनरी',
  'cleaning & sanitation': 'सफाई और स्वच्छता',
  'maintenance & hardware': 'मेंटेनेंस और हार्डवेयर',
  'guest entertainment': 'गेस्ट मनोरंजन',
  'staff welfare': 'स्टाफ कल्याण',
  'marketing & highway signs': 'मार्केटिंग और हाईवे बोर्ड',
  'repairs & maintenance': 'मरम्मत और रखरखाव',
  'miscellaneous': 'विविध खर्च',
  'vegetables & fruits': 'सब्जियां और फल',
  'groceries & spices': 'किराना और मसाले',
  'dairy & milk': 'डेयरी और दूध',
  'lpg & fuel': 'एलपीजी और ईंधन',
  'disposables & packaging': 'डिस्पोजेबल और पैकेजिंग',
  'uniforms & linens': 'यूनिफॉर्म और लिनन',
  'seafood & poultry': 'सीफूड और पोल्ट्री',
  'stationery & office supplies': 'स्टेशनरी और ऑफिस सामग्री',

  // Common Recipe Formulations & Bases
  'makhani gravy base': 'मखनी ग्रेवी बेस',
  'dal tadka base': 'दाल तड़का बेस',
  'gatta curry base': 'गट्टा करी बेस',
  'kadhi base': 'कढ़ी बेस',
  'gulab jamun prep': 'गुलाब जामुन प्रेप',
  'green mint chutney': 'हरी पुदीना चटनी',

  // Store & Organization Locations
  'central store room': 'सेंट्रल स्टोर रूम',
  'central store': 'सेंट्रल स्टोर',
  'beverage counter': 'बेवरेज काउंटर',
  'kitchen production area': 'किचन प्रोडक्शन एरिया',
  'maharaja dining hall': 'महाराजा डाइनिंग हॉल',
  'maharani dining hall': 'महारानी डाइनिंग हॉल',
  'maharaja hall': 'महाराजा हॉल',
  'maharani hall': 'महारानी हॉल',
  'entertainment area': 'मनोरंजन क्षेत्र',
  'gate & security': 'गेट और सिक्योरिटी',
  'north indian kitchen': 'नॉर्थ इंडियन किचन',
  'chinese kitchen': 'चाइनीज़ किचन',
  'tandoori section': 'तंदूरी सेक्शन',
  'beverage & juice section': 'बेवरेज और जूस सेक्शन',
  'snacks & chaat section': 'स्नैक्स और चाट सेक्शन',
  'management': 'मैनेजमेंट',
  'accounts & admin': 'लेखा एवं प्रशासन',
  'kitchen & production': 'रसोई एवं उत्पादन',
  'service & beverage': 'सर्विस एवं पेय पदार्थ',
  'stores & inventory': 'स्टोर एवं इन्वेंटरी',
  'performances & activities': 'कला व सांस्कृतिक गतिविधियां',

  // Geographic Locations & Cities (RTO & Gate Origins)
  'moradabad': 'मुरादाबाद',
  'amroha': 'अमरोहा',
  'rampur': 'रामपुर',
  'budaun': 'बदायूं',
  'bareilly': 'बरेली',
  'sambhal': 'संभल',
  'hapur': 'हापुड़',
  'meerut': 'मेरठ',
  'noida': 'नोएडा',
  'ghaziabad': 'गाजियाबाद',
  'aligarh': 'अलीगढ़',
  'agra': 'आगरा',
  'mathura': 'मथुरा',
  'lucknow': 'लखनऊ',
  'kanpur': 'कानपुर',
  'kanpur nagar': 'कानपुर नगर',
  'kanpur dehat': 'कानपुर देहात',
  'unnao': 'उन्नाव',
  'etawah': 'इटावा',
  'mainpuri': 'मैनपुरी',
  'pilibhit': 'पीलीभीत',
  'shahjahanpur': 'शाहजहांपुर',
  'bijnor': 'बिजनौर',
  'muzaffarnagar': 'मुज़फ्फरनगर',
  'saharanpur': 'सहारनपुर',
  'bulandshahr': 'बुलंदशहर',
  'baghpat': 'बागपत',
  'shamli': 'शामली',
  'firozabad': 'फ़िरोज़ाबाद',
  'etah': 'एटा',
  'kasganj': 'कासगंज',
  'hathras': 'हाथरस',
  'farrukhabad': 'फ़र्रूख़ाबाद',
  'kannauj': 'कन्नौज',
  'auraiya': 'औरैया',
  'jhansi': 'झाँसी',
  'lalitpur': 'ललितपुर',
  'jalaun': 'जालौन',
  'orai': 'उरई',
  'hamirpur': 'हमीरपुर',
  'mahoba': 'महोबा',
  'banda': 'बांदा',
  'chitrakoot': 'चित्रकूट',
  'fatehpur': 'फ़तेहपुर',
  'pratapgarh': 'प्रतापगढ़',
  'kaushambi': 'कौशाम्बी',
  'prayagraj': 'प्रयागराज',
  'allahabad': 'प्रयागराज',
  'varanasi': 'वाराणसी',
  'jaunpur': 'जौनपुर',
  'ghazipur': 'गाज़ीपुर',
  'chandauli': 'चंदौली',
  'mirzapur': 'मिर्ज़ापुर',
  'sonbhadra': 'सोनभद्र',
  'bhadohi': 'भदोही',
  'gorakhpur': 'गोरखपुर',
  'deoria': 'देवरिया',
  'kushinagar': 'कुशीनगर',
  'maharajganj': 'महराजगंज',
  'basti': 'बस्ती',
  'siddharthnagar': 'सिद्धार्थनगर',
  'sant kabir nagar': 'संत कबीर नगर',
  'azamgarh': 'आज़मगढ़',
  'mau': 'मऊ',
  'ballia': 'बलिया',
  'faizabad': 'अयोध्या',
  'ayodhya': 'अयोध्या',
  'barabanki': 'बाराबंकी',
  'sultanpur': 'सुल्तानपुर',
  'amethi': 'अमेठी',
  'ambedkar nagar': 'अंबेडकर नगर',
  'gonda': 'गोंडा',
  'bahraich': 'बहराइच',
  'shravasti': 'श्रावस्ती',
  'balrampur': 'बलरामपुर',
  'hardoi': 'हरदोई',
  'sitapur': 'सीतापुर',
  'lakhimpur': 'लखीमपुर खीरी',
  'kheri': 'लखीमपुर खीरी',
  'raebareli': 'रायबरेली',

  // Delhi & NCR
  'delhi': 'दिल्ली',
  'new delhi': 'नई दिल्ली',
  'north delhi': 'उत्तरी दिल्ली',
  'south delhi': 'दक्षिणी दिल्ली',
  'west delhi': 'पश्चिमी दिल्ली',
  'east delhi': 'पूर्वी दिल्ली',
  'central delhi': 'मध्य दिल्ली',
  'north east delhi': 'उत्तर-पूर्वी दिल्ली',
  'north west delhi': 'उत्तर-पश्चिमी दिल्ली',
  'south west delhi': 'दक्षिण-पश्चिमी दिल्ली',
  'south east delhi': 'दक्षिण-पूर्वी दिल्ली',
  'rohini': 'रोहिणी',
  'dwarka': 'द्वारका',
  'mayur vihar': 'मयूर विहार',
  'rajouri garden': 'राजौरी गार्डन',
  'vasant vihar': 'वसंत विहार',
  'surajmal vihar': 'सूरजमल विहार',

  // Haryana
  'haryana': 'हरियाणा',
  'gurugram': 'गुरुग्राम',
  'gurgaon': 'गुरुग्राम',
  'faridabad': 'फरीदाबाद',
  'ballabgarh': 'बल्लभगढ़',
  'rewari': 'रेवाड़ी',
  'yamunanagar': 'यमुनानगर',
  'jagadhri': 'जगाधरी',
  'ambala': 'अंबाला',
  'panchkula': 'पंचकूला',
  'karnal': 'करनाल',
  'panipat': 'पानीपत',
  'sonipat': 'सोनीपत',
  'rohtak': 'रोहतक',
  'hisar': 'हिसार',
  'kurukshetra': 'कुरुक्षेत्र',
  'kaithal': 'कैथल',
  'jhajjar': 'झज्जर',
  'bahadurgarh': 'बहादुरगढ़',
  'bhiwani': 'भिवानी',
  'charkhi dadri': 'चरखी दादरी',
  'fatehabad': 'फतेहाबाद',
  'sirsa': 'सिरसा',
  'jind': 'जींद',
  'palwal': 'पलवल',
  'nuh': 'नूंह',
  'mewat': 'मेवात',
  'mahendragarh': 'महेंद्रगढ़',
  'narnaul': 'नारनौल',
  'pataudi': 'पटौदी',
  'badhra': 'बाढड़ा',

  // Uttarakhand
  'uttarakhand': 'उत्तराखंड',
  'dehradun': 'देहरादून',
  'haridwar': 'हरिद्वार',
  'roorkee': 'रुड़की',
  'rishikesh': 'ऋषिकेश',
  'rudrapur': 'रुद्रपुर',
  'kashipur': 'काशीपुर',
  'udham singh nagar': 'उधम सिंह नगर',
  'nainital': 'नैनीताल',
  'haldwani': 'हल्द्वानी',
  'ramnagar': 'रामनगर',
  'almora': 'अल्मोड़ा',
  'ranikhet': 'रानीखेत',
  'pithoragarh': 'पिथौरागढ़',
  'bageshwar': 'बागेश्वर',
  'champawat': 'चंपावत',
  'chamoli': 'चमोली',
  'gopeshwar': 'गोपेश्वर',
  'pauri': 'पौड़ी गढ़वाल',
  'pauri garhwal': 'पौड़ी गढ़वाल',
  'kotdwar': 'कोटद्वार',
  'tehri': 'टिहरी गढ़वाल',
  'tehri garhwal': 'टिहरी गढ़वाल',
  'uttarkashi': 'उत्तरकाशी',
  'rudraprayag': 'रुद्रप्रयाग',

  // Rajasthan
  'rajasthan': 'राजस्थान',
  'jaipur': 'जयपुर',
  'jaipur south': 'जयपुर साउथ',
  'jaipur central': 'जयपुर सेंट्रल',
  'kota': 'कोटा',
  'jodhpur': 'जोधपुर',
  'udaipur': 'उदयपुर',
  'ajmer': 'अजमेर',
  'bikaner': 'बीकानेर',
  'alwar': 'अलवर',
  'bhiwadi': 'भिवाड़ी',
  'bharatpur': 'भरतपुर',
  'bhilwara': 'भीलवाड़ा',
  'sikar': 'सीकर',
  'jhunjhunu': 'झुंझुनू',
  'churu': 'चूरू',
  'sri ganganagar': 'श्रीगंगानगर',
  'hanumangarh': 'हनुमानगढ़',
  'nagaur': 'नागौर',
  'pali': 'पाली',
  'barmer': 'बाड़मेर',
  'jaisalmer': 'जैसलमेर',
  'jalore': 'जालौर',
  'sirohi': 'सिरोही',
  'chittorgarh': 'चित्तौड़गढ़',
  'rajsamand': 'राजसमंद',
  'banswara': 'बांसवाड़ा',
  'dungarpur': 'डूंगरपुर',
  'pratapgarh rajasthan': 'प्रतापगढ़',
  'bundi': 'बूंदी',
  'baran': 'बारां',
  'jhalawar': 'झालावाड़',
  'sawai madhopur': 'सवाई माधोपुर',
  'tonk': 'टोंक',
  'dausa': 'दौसा',
  'dholpur': 'धौलपुर',
  'karauli': 'करौली',

  // Madhya Pradesh
  'madhya pradesh': 'मध्य प्रदेश',
  'bhopal': 'भोपाल',
  'indore': 'इंदौर',
  'gwalior': 'ग्वालियर',
  'jabalpur': 'जबलपुर',
  'ujjain': 'उज्जैन',
  'sagar': 'सागर',
  'rewa': 'रीवा',
  'satna': 'सतना',
  'shahdol': 'शहडोल',
  'neemuch': 'नीमच',
  'mandsaur': 'मंदसौर',
  'ratlam': 'रतलाम',
  'morena': 'मुरैना',
  'bhind': 'भिंड',
  'shivpuri': 'शिवपुरी',
  'guna': 'गुना',
  'chhatarpur': 'छतरपुर',
  'damoh': 'दमोह',
  'panna': 'पन्ना',
  'tikamgarh': 'टीकमगढ़',
  'katni': 'कटनी',
  'chhindwara': 'छिंदवाड़ा',
  'hoshangabad': 'होशंगाबाद',
  'sehore': 'सीहोर',
  'vidisha': 'विदिशा',

  // Jharkhand & Bihar
  'jharkhand': 'झारखंड',
  'ranchi': 'राँची',
  'jamshedpur': 'जमशेदपुर',
  'dhanbad': 'धनबाद',
  'bokaro': 'बोकारो',
  'hazaribagh': 'हज़ारीबाग़',
  'deoghar': 'देवघर',
  'giridih': 'गिरिडीह',
  'bihar': 'बिहार',
  'patna': 'पटना',
  'gaya': 'गया',
  'muzaffarpur': 'मुज़फ़्फ़रपुर',
  'bhagalpur': 'भागलपुर',
  'darbhanga': 'दरभंगा',
  'purnia': 'पूर्णिया',

  // Punjab, Chandigarh & Himachal Pradesh
  'punjab': 'पंजाब',
  'chandigarh': 'चंडीगढ़',
  'ludhiana': 'लुधियाना',
  'amritsar': 'अमृतसर',
  'jalandhar': 'जालंधर',
  'patiala': 'पटियाला',
  'bathinda': 'बठिंडा',
  'mohali': 'मोहाली',
  'himachal pradesh': 'हिमाचल प्रदेश',
  'shimla': 'शिमला',
  'dharamshala': 'धर्मशाला',
  'mandi': 'मंडी',
  'solan': 'सोलन',
  'kullu': 'कुल्लू',
  'manali': 'मनाली',
  'chamba': 'चंबा',
  'una': 'ऊना',
  'bilaspur': 'बिलासपुर',
  'hamirpur hp': 'हमीरपुर',

  // Other States
  'uttar pradesh': 'उत्तर प्रदेश',
  'gujarat': 'गुजरात',
  'maharashtra': 'महाराष्ट्र',
  'west bengal': 'पश्चिम बंगाल',
  'odisha': 'ओडिशा',
  'chhattisgarh': 'छत्तीसगढ़',
  'assam': 'असम',
  'andhra pradesh': 'आंध्र प्रदेश',
  'telangana': 'तेलंगाना',
  'karnataka': 'कर्नाटक',
  'tamil nadu': 'तमिलनाडु',
  'kerala': 'केरल',
  'goa': 'गोवा',

  // Roles
  'head chef': 'हेड शेफ',
  'chef': 'शेफ',
  'cook': 'कुक',
  'captain': 'कैप्टन',
  'steward': 'स्टीवर्ड',
  'cashier': 'कैशियर',
  'storekeeper': 'स्टोरकीपर',
  'manager': 'मैनेजर',
  'gate marshall': 'गेट मार्शल',
  'commis chef': 'सहायक रसोइया',
  'accountant': 'अकाउंटेंट',

  // Payment Methods
  'cash': 'नकद',
  'card': 'कार्ड',
  'bank transfer': 'बैंक ट्रांसफर',
  'upi': 'यूपीआई',
  'lancho': 'लांचो',
  'other': 'अन्य',

  // Units
  'kilogram': 'किलोग्राम',
  'gram': 'ग्राम',
  'liter': 'लीटर',
  'milliliter': 'मिलीलीटर',
  'piece': 'पीस',
  'box': 'बॉक्स',
  'cylinder': 'सिलेंडर',

  // Activities
  'camel ride': 'ऊँट की सवारी',
  'champi maalish': 'चंपी मालिश',
  'game stalls': 'खेल स्टॉल',
  'mehendi': 'मेहंदी',

  // Financial Cost Rules
  'property rent': 'संपत्ति किराया',
  'internet & telecom': 'इंटरनेट और टेलीकॉम',
  'electricity (operational estimate)': 'बिजली (अनुमानित लागत)',
  'investor share': 'निवेशक हिस्सा',

  // Common Inventory Items
  'sunflower oil': 'सनफ्लावर ऑयल',
  'refined sunflower oil': 'रिफाइंड सनफ्लावर ऑयल',
  'refined mustard oil': 'रिफाइंड सरसों का तेल',
  'mustard oil': 'सरसों का तेल',
  'desi ghee': 'देसी घी',
  'fresh malai paneer': 'ताज़ा मलाई पनीर',
  'malai paneer': 'मलाई पनीर',
  'paneer': 'पनीर',
  'stainless steel table spoons': 'स्टेनलेस स्टील चम्मच',
  'napkin stand': 'नैपकिन स्टैंड',
  'wall-mounted liquid soap dispenser': 'लिक्विड सोप डिस्पेंसर',
  'service khaki shirt (m)': 'सर्विस खाकी शर्ट (M)',
  'service khaki shirt': 'सर्विस खाकी शर्ट',

  // Common Menu Items
  'premium thali': 'प्रीमियम थाली',
  'punjabi premium thali': 'पंजाबी प्रीमियम थाली',
  'punjabi special thali': 'पंजाबी स्पेशल थाली',
  'executive thali': 'एग्जीक्यूटिव थाली',
  'special thali': 'स्पेशल थाली',
  'aloo onion paratha': 'आलू प्याज़ पराठा',
  'aloo pyaaz paratha': 'आलू प्याज़ पराठा',
  'yatra special thali': 'यात्रा स्पेशल थाली',
  'green chilli sauce': 'ग्रीन चिली सॉस',
  'red chilli sauce': 'रेड चिली सॉस',
  'chilli garlic sauce': 'चिली गार्लिक सॉस',
  'sweet chilli sauce': 'स्वीट चिली सॉस',
  'green pesto pasta sauce': 'ग्रीन पेस्टो पास्ता सॉस',
  'maggi seasoning sauce': 'मैगी सीज़निंग सॉस',
  'herb chilli burger patty': 'हर्ब चिली बर्गर पैटी',
  'red chilli powder': 'लाल मिर्च पाउडर',
  'kashmiri chilli powder': 'कश्मीरी लाल मिर्च पाउडर',
  'white pepper powder': 'सफेद मिर्च पाउडर',
  'black pepper powder': 'काली मिर्च पाउडर',
  'bhindi do pyaaza': 'भिंडी दो प्याज़ा',
  'baingain / brinjal': 'बैंगन',
  'mota lehsun / whole garlic': 'मोटा लहसुन / साबुत लहसुन',
  'black beans': 'ब्लैक बीन्स',
  'green olives whole': 'साबुत हरे जैतून',
  'sliced green olives': 'स्लाइस्ड हरे जैतून',
  'cream bell': 'क्रीम बेल',
  'cream bell (butterscotch caramel)': 'क्रीम बेल (बटरस्कॉच कैरामेल)',
  'cream bell (butter crunch)': 'क्रीम बेल (बटर क्रंच)',
  'cream bell (centre treat)': 'क्रीम बेल (सेंटर ट्रीट)',
  'cream bell (choco brownie)': 'क्रीम बेल (चोको ब्राउनी)',
  'cream bell (choco hazelnut)': 'क्रीम बेल (चोको हेज़लनट)',
  'cream bell (american nuts)': 'क्रीम बेल (अमेरिकन नट्स)',
  'cream bell (mango dolly)': 'क्रीम बेल (मैंगो डॉली)',
  'cream bell (matka kulfi)': 'क्रीम बेल (मटका कुल्फी)',
  'cream bell (rabdi malai kulfi)': 'क्रीम बेल (रबड़ी मलाई कुल्फी)',
  'cream bell (rasmalai kulfi)': 'क्रीम बेल (रसमलाई कुल्फी)',
  'cream bell (royal dry fruit)': 'क्रीम बेल (रॉयल ड्राई फ्रूट)',
  'cream bell (sacch mucch aam)': 'क्रीम बेल (सच मुच आम)',
  'cream bell (silky chocolate)': 'क्रीम बेल (सिल्की चॉकलेट)',
  'cream bell (party slice cassata)': 'क्रीम बेल (पार्टी स्लाइस कसाटा)',
  'cookies & cream': 'कुकीज़ एंड क्रीम',
  'dahi bhala': 'दही भल्ला',
  'dahi bhalla': 'दही भल्ला',
  'dahi papdi chaat': 'दही पापड़ी चाट',
  'unlimited rajasthani breakfast': 'अनलिमिटेड राजस्थानी ब्रेकफास्ट',
  'wedding lunch buffet': 'वेडिंग लंच बुफे',
};

// 2. Comprehensive Vocabulary Word Dictionary (English Word -> Devanagari)
const WORD_DICTIONARY: Record<string, string> = {
  // Connectors & Common Qualifiers
  '&': 'और',
  'and': 'और',
  'or': 'या',
  'of': 'का',
  'with': 'सहित',
  'special': 'स्पेशल',
  'specials': 'स्पेशल',
  'executive': 'एग्जीक्यूटिव',
  'premium': 'प्रीमियम',
  'deluxe': 'डीलक्स',
  'royal': 'रॉयल',
  'classic': 'क्लासिक',
  'regular': 'रेगुलर',
  'small': 'छोटा',
  'large': 'बड़ा',
  'medium': 'मीडियम',
  'extra': 'एक्स्ट्रा',
  'fresh': 'ताज़ा',
  'fried': 'फ्राइड',
  'crispy': 'क्रिस्पी',
  'hot': 'हॉट',
  'cold': 'कोल्ड',
  'sweet': 'मीठा',
  'spicy': 'मसालेदार',
  'steamed': 'स्टीम्ड',
  'roasted': 'रोस्टेड',
  'boiled': 'उबला',
  'stuffed': 'भरवां',
  'pure': 'शुद्ध',
  'refined': 'रिफाइंड',
  'dry': 'ड्राई',
  'gravy': 'ग्रेवी',
  'base': 'बेस',
  'prep': 'प्रेप',
  'preparation': 'तैयारी',
  'preparations': 'तैयारियां',
  'kadhi': 'कढ़ी',
  'chasni': 'चाशनी',
  'dough': 'डो',
  'chutney': 'चटनी',
  'decoction': 'काढ़ा',

  // Basic Foods & Preparations
  'thali': 'थाली',
  'paratha': 'पराठा',
  'parantha': 'परांठा',
  'roti': 'रोटी',
  'naan': 'नान',
  'kulcha': 'कुलचा',
  'puri': 'पूरी',
  'bhatura': 'भटूरा',
  'bhature': 'भटूरे',
  'chole': 'छोले',
  'dal': 'दाल',
  'makhani': 'मखनी',
  'tadka': 'तड़का',
  'fry': 'फ्राई',
  'rice': 'चावल',
  'jeera': 'जीरा',
  'pulao': 'पुलाव',
  'biryani': 'बिरयानी',
  'khichdi': 'खिचड़ी',
  'sabzi': 'सब्ज़ी',
  'subzi': 'सब्ज़ी',
  'curry': 'करी',
  'kofta': 'कोफ्ता',
  'kadhai': 'कड़ाही',
  'handi': 'हांडी',
  'tawa': 'तवा',
  'shahi': 'शाही',
  'butter': 'बटर',
  'masala': 'मसाला',
  'paneer': 'पनीर',
  'soya': 'सोया',
  'chaap': 'चाप',
  'mushroom': 'मशरूम',
  'corn': 'कॉर्न',
  'raita': 'रायता',
  'boondi': 'बूंदी',
  'papad': 'पापड़',
  'salad': 'सलाद',
  'soup': 'सूप',
  'snacks': 'स्नैक्स',
  'starter': 'स्टार्टर',
  'starters': 'स्टार्टर्स',
  'platter': 'प्लैट्टर',
  'combo': 'कॉम्बो',
  'roll': 'रोल',
  'sandwich': 'सैंडविच',
  'sandwiches': 'सैंडविच',
  'pizza': 'पिज़्ज़ा',
  'pasta': 'पास्ता',
  'burger': 'बर्गर',
  'garlic': 'गार्लिक',
  'bread': 'ब्रेड',
  'noodles': 'नूडल्स',
  'manchurian': 'मंचूरियन',
  'maggi': 'मैगी',
  'chaat': 'चाट',
  'tikki': 'टिक्की',
  'samosa': 'समोसा',
  'kachori': 'कचौरी',
  'dahi': 'दही',
  'bhalla': 'भल्ला',
  'golgappa': 'गोलगप्पा',
  'pav': 'पाव',
  'bhaji': 'भाजी',

  // Regional / Cultural
  'punjabi': 'पंजाबी',
  'rajasthani': 'राजस्थानी',
  'marwadi': 'मारवाड़ी',
  'gujarati': 'गुजराती',
  'south': 'साउथ',
  'north': 'नॉर्थ',
  'chinese': 'चाइनीज़',
  'italian': 'इटालियन',
  'continental': 'कॉन्टिनेंटल',
  'yatra': 'यात्रा',
  'ghoomar': 'घूमर',
  'jodhpuri': 'जोधपुरी',
  'bikaneri': 'बीकानेरी',
  'jaipuri': 'जयपुरी',
  'gatta': 'गट्टा',
  'gatte': 'गट्टे',
  'sangri': 'सांगरी',
  'kair': 'कैर',
  'churma': 'चूरमा',
  'baati': 'बाटी',
  'khoba': 'खोबा',

  // Vegetables & Ingredients
  'oil': 'ऑयल',
  'oils': 'ऑयल',
  'sunflower': 'सनफ्लावर',
  'mustard': 'सरसों',
  'ghee': 'घी',
  'wheat': 'गेहूं',
  'flour': 'आटा',
  'atta': 'आटा',
  'maida': 'मैदा',
  'besan': 'बेसन',
  'suji': 'सूजी',
  'sugar': 'चीनी',
  'salt': 'नमक',
  'milk': 'दूध',
  'cream': 'क्रीम',
  'vanilla': 'वनीला',
  'cheese': 'चीज़',
  'curd': 'दही',
  'potato': 'आलू',
  'aloo': 'आलू',
  'tomato': 'टमाटर',
  'tamatar': 'टमाटर',
  'onion': 'प्याज़',
  'pyaaz': 'प्याज़',
  'ginger': 'अदरक',
  'adrak': 'अदरक',
  'lahsun': 'लहसुन',
  'chilli': 'मिर्च',
  'mirch': 'मिर्च',
  'coriander': 'धनिया',
  'dhaniya': 'धनिया',
  'mint': 'पुदीना',
  'lemon': 'नींबू',
  'nimbu': 'नींबू',
  'peas': 'मटर',
  'matar': 'मटर',
  'gobhi': 'गोभी',
  'cauliflower': 'गोभी',
  'cabbage': 'पत्ता गोभी',
  'capsicum': 'शिमला मिर्च',
  'carrot': 'गाजर',
  'cucumber': 'खीरा',
  'kheera': 'खीरा',
  'methi': 'मेथी',
  'palak': 'पालक',
  'spinach': 'पालक',
  'kaju': 'काजू',
  'cashew': 'काजू',
  'badam': 'बादाम',
  'almond': 'बादाम',
  'pista': 'पिस्ता',
  'raisins': 'किशमिश',
  'kishmish': 'किशमिश',
  'sev': 'सेव',
  'namkeen': 'नमकीन',
  'chana': 'चना',
  'rajma': 'राजमा',
  'moong': 'मूंग',
  'urad': 'उड़द',
  'toor': 'तूर',
  'masoor': 'मसूर',

  // Beverages & Sweets
  'tea': 'चाय',
  'chai': 'चाय',
  'coffee': 'कॉफ़ी',
  'shake': 'शेक',
  'milkshake': 'मिल्कशेक',
  'milkshakes': 'मिल्कशेक',
  'mocktail': 'मॉकटेल',
  'mocktails': 'मॉकटेल',
  'juice': 'जूस',
  'lassi': 'लस्सी',
  'chhach': 'छाछ',
  'buttermilk': 'छाछ',
  'water': 'पानी',
  'soda': 'सोडा',
  'cooler': 'कूलर',
  'mojito': 'मोहितो',
  'dessert': 'डेज़र्ट',
  'desserts': 'डेज़र्ट',
  'sweets': 'मिठाई',
  'gulab': 'गुलाब',
  'jamun': 'जामुन',
  'rasgulla': 'रसगुल्ला',
  'halwa': 'हलवा',
  'kheer': 'खीर',
  'ice': 'आइस',
  'icecream': 'आइसक्रीम',
  'ice cream': 'आइसक्रीम',
  'kulfi': 'कुल्फी',
  'rabdi': 'रबड़ी',
  'jalebi': 'जलेबी',

  // Store, Supplies & Hardware
  'gas': 'गैस',
  'lpg': 'एलपीजी',
  'commercial': 'कमर्शियल',
  'cylinder': 'सिलेंडर',
  'diesel': 'डीजल',
  'fuel': 'ईंधन',
  'detergent': 'डिटर्जेंट',
  'soap': 'साबुन',
  'liquid': 'लिक्विड',
  'dispenser': 'डिस्पेंसर',
  'sanitizer': 'सैनिटाइज़र',
  'broom': 'झाड़ू',
  'wiper': 'वाइपर',
  'pocha': 'पोछा',
  'tissue': 'टिशू',
  'napkin': 'नैपकिन',
  'paper': 'पेपर',
  'box': 'बॉक्स',
  'boxes': 'बॉक्स',
  'packaging': 'पैकेजिंग',
  'disposables': 'डिस्पोजेबल',
  'foil': 'फॉइल',
  'glass': 'ग्लास',
  'cup': 'कप',
  'cups': 'कप',
  'plate': 'प्लेट',
  'plates': 'प्लेट',
  'spoon': 'चम्मच',
  'spoons': 'चम्मच',
  'fork': 'कांटा',
  'forks': 'कांटे',
  'bowl': 'कटोरी',
  'bowls': 'कटोरी',
  'knife': 'चाकू',
  'dustbin': 'कूड़ेदान',
  'bag': 'बैग',
  'bags': 'बैग',
  'garbage': 'कचरा',
  'uniform': 'यूनिफॉर्म',
  'uniforms': 'यूनिफॉर्म',
  'shirt': 'शर्ट',
  'pant': 'पैंट',
  'trousers': 'पैंट',
  'apron': 'एप्रन',
  'cap': 'कैप',
  'gloves': 'दस्ताने',
  'tie': 'टाई',
  'khaki': 'खाकी',
  'table': 'टेबल',
  'stand': 'स्टैंड',
  'stainless': 'स्टेनलेस',
  'steel': 'स्टील',
  'vegetable': 'सब्ज़ी',
  'vegetables': 'सब्ज़ियां',
  'fruit': 'फल',
  'fruits': 'फल',
  'grocery': 'किराना',
  'groceries': 'किराना',
  'spice': 'मसाला',
  'spices': 'मसाले',
  'dairy': 'डेयरी',
  'poultry': 'पोल्ट्री',
  'seafood': 'सीफूड',
  'linens': 'लिनन',
  'hardware': 'हार्डवेयर',
  'sanitation': 'स्वच्छता',
  'cleaning': 'सफाई',
  'supplies': 'सामग्री',
  'office': 'ऑफिस',
  'green': 'हरी',

  // Organization & Staffing
  'kitchen': 'किचन',
  'service': 'सर्विस',
  'stores': 'स्टोर्स',
  'store': 'स्टोर',
  'room': 'रूम',
  'counter': 'काउंटर',
  'area': 'एरिया',
  'hall': 'हॉल',
  'section': 'सेक्शन',
  'gate': 'गेट',
  'security': 'सिक्योरिटी',
  'production': 'प्रोडक्शन',
  'accounts': 'लेखा',
  'admin': 'प्रशासन',
  'head': 'हेड',
  'marshall': 'मार्शल',
  'captain': 'कैप्टन',
  'steward': 'स्टीवर्ड',
  'cashier': 'कैशियर',
  'storekeeper': 'स्टोरकीपर',
  'manager': 'मैनेजर',
  'assistant': 'सहायक',
  'welfare': 'कल्याण',
  'entertainment': 'मनोरंजन',
  'activities': 'गतिविधियां',
  'attractions': 'आकर्षण',

  // Units
  'kg': 'किग्रा',
  'gm': 'ग्रा',
  'g': 'ग्रा',
  'ltr': 'ली',
  'l': 'ली',
  'ml': 'मिली',
  'pcs': 'पीस',
  'pc': 'पीस',
  'pkt': 'पैकेट',
  'packet': 'पैकेट',
  'bottle': 'बोतल',
  // Extended Culinary, Spice, Brand & Packaging Vocabulary (prevents phonetic misspellings)
  'sauce': 'सॉस',
  'sauces': 'सॉस',
  'powder': 'पाउडर',
  'kashmiri': 'कश्मीरी',
  'seasoning': 'सीज़निंग',
  'patty': 'पैटी',
  'pesto': 'पेस्टो',
  'goldiee': 'गोल्डी',
  'everest': 'एवरेस्ट',
  'amul': 'अमूल',
  'bisleri': 'बिसलेरी',
  'kinley': 'किनले',
  'loose': 'खुला',
  'generic': 'सामान्य',
  'red': 'लाल',
  'black': 'काला',
  'white': 'सफेद',
  'yellow': 'पीला',
  'pepper': 'मिर्च',
  'chili': 'मिर्च',
  'chilly': 'मिर्च',
  'beans': 'बीन्स',
  'brinjal': 'बैंगन',
  'baingain': 'बैंगन',
  'bhindi': 'भिंडी',
  'arhar': 'अरहर',
  'bhusa': 'भूसा',
  'frooti': 'फ्रूटी',
  'herb': 'हर्ब',
  'strawberry': 'स्ट्रॉबेरी',
  'crush': 'क्रश',
  'syrup': 'सिरप',
  'disposable': 'डिस्पोज़ेबल',
  'bamboo': 'बांस',
  'fiber': 'फाइबर',
  'spray': 'स्प्रे',
  'phenyl': 'फिनाइल',
  'hand': 'हैंड',
  'wash': 'वॉश',
  'sleeve': 'स्लीव',
  'olives': 'जैतून',
  'olive': 'जैतून',
  'whole': 'साबुत',
  'sliced': 'स्लाइस्ड',
  'peanut': 'मूंगफली',
  'peanuts': 'मूंगफली',
  'sarson': 'सरसों',
  'saag': 'साग',
  'ka': 'का',
  'ki': 'की',
  'ke': 'के',
  'seekh': 'सीख',
  'soft': 'सॉफ्ट',
  'toned': 'टोंड',
  'turpentine': 'तारपीन',
  'dhuli': 'धुली',
  'malka': 'मलका',
  'supari': 'सुपारी',
  'kulhad': 'कुल्हड़',
  'flower': 'फूल',
  'flowers': 'फूल',
  'chocolate': 'चॉकलेट',
  'choco': 'चोको',
  'slice': 'स्लाइस',
  'cone': 'कोन',
  'fudge': 'फज',
  'cookie': 'कुकी',
  'cookies': 'कुकीज़',
  'caramel': 'कैरामेल',
  'butterscotch': 'बटरस्कॉच',
  'brownie': 'ब्राउनी',
  'hazelnut': 'हेज़लनट',
  'cassata': 'कसाटा',
  'student': 'स्टूडेंट',
  'students': 'स्टूडेंट्स',
  'teacher': 'टीचर',
  'teachers': 'टीचर्स',
  'complimentary': 'कॉम्प्लिमेंटरी',
  'school': 'स्कूल',
  'picnic': 'पिकनिक',
  'driver': 'ड्राइवर',
  'drivers': 'ड्राइवर',
  'pass': 'पास',
  'ticket': 'टिकट',
  'buffet': 'बुफे',
  'wedding': 'वेडिंग',
  'lunch': 'लंच',
  'breakfast': 'ब्रेकफास्ट',
  'farewell': 'फेयरवेल',
  'party': 'पार्टी',
  'popcorn': 'पॉपकॉर्न',
  'full': 'फुल',
  'half': 'हाफ',
  'mini': 'मिनी',
  'female': 'महिला',
  'male': 'पुरुष',
  'couple': 'कपल',
  'drink': 'ड्रिंक',
  'drinks': 'ड्रिंक्स',
  'pepsi': 'पेप्सी',
  'mirinda': 'मिरिंडा',
  'fanta': 'फैंटा',
  'sprite': 'स्प्राइट',
  'coke': 'कोक',
  'bell': 'बेल',
  'treat': 'ट्रीट',
  'centre': 'सेंटर',
  'center': 'सेंटर',
  'mango': 'मैंगो',
  'dolly': 'डॉली',
  'matka': 'मटका',
  'silky': 'सिल्की',
  'crunchy': 'क्रंची',
  'crunch': 'क्रंच',
  'double': 'डबल',
  'spring': 'स्प्रिंग',
  'unlimited': 'अनलिमिटेड',
  'veg': 'वेज',
  'mixed': 'मिक्स्ड',
  'mix': 'मिक्स',
  'plain': 'प्लेन',
  'pakoda': 'पकोड़ा',
  'pakode': 'पकोड़े',
  'papdi': 'पापड़ी',
  'golgpe': 'गोलगप्पे',
  'sabudana': 'साबूदाना',
  'sabdana': 'साबूदाना',
  'meetha': 'मीठा',
  'khatta': 'खट्टा',
  'kala': 'काला',
  'safed': 'सफेद',
  'peeli': 'पीली',
  'mota': 'मोटा',
  'chota': 'छोटा',
  'bada': 'बड़ा',
  'navratri': 'नवरात्रि',
  'pandit': 'पंडित',
  'jyotish': 'ज्योतिष',
  'dandiya': 'डांडिया',
  'sticks': 'स्टिक्स',
  'rajwadi': 'राजवाड़ी',
  'mewari': 'मेवाड़ी',
  'marwari': 'मारवाड़ी',
  'jalapeno': 'जलापेनो',
  'jalapeño': 'जलापेनो',
  'peri': 'पेरी',
  'kernels': 'कर्नेल',
  'blue': 'ब्लू',
  'curacao': 'कुराकाओ',
  'gehu': 'गेहूँ',
  'singhada': 'सिंघाड़ा',
  'makka': 'मक्का',
  'kuttu': 'कुट्टू',
  'bajra': 'बाजरा',
  'aata': 'आटा',
  'gond': 'गोंद',
  'pak': 'पाक',
  'laccha': 'लच्छा',
  'lachha': 'लच्छा',
  'mooli': 'मूली',
  'lehsun': 'लहसुन',
  'diced': 'डाइस्ड',
  'blend': 'ब्लेंड',
  'do': 'दो',
  'pyaaza': 'प्याज़ा',
  'singaporean': 'सिंगापुरी',
  'manchow': 'मनचाओ',
  'tan': 'तंदूरी',
  'tandoori': 'तंदूरी',
  'tikka': 'टिक्का',
  'test': 'टेस्ट',
  'item': 'आइटम',
  'tip': 'टिप',
  'camel': 'ऊंट',
  'adult': 'वयस्क',
  'child': 'बच्चा',
  'early': 'अर्ली',
  'bird': 'बर्ड',
  'bus': 'बस',
  'packing': 'पैकिंग',
  'kesar': 'केसर',
  'malai': 'मलाई',
  'rabri': 'रबड़ी',
  'rasmalai': 'रसमलाई',
};

// 3. Fallback Phonetic Transliteration (English Alphabet to Natural Devanagari)
// Handles silent trailing 'e', soft 'c' (ce/ci/cy -> स), consonant gemination dedup, and initial s-clusters.
const PHONETIC_CONSONANTS: [RegExp, string][] = [
  [/^chh/i, 'छ'],
  [/^sch/i, 'स्क'],
  [/^kh/i, 'ख'],
  [/^gh/i, 'घ'],
  [/^ch/i, 'च'],
  [/^jh/i, 'झ'],
  [/^th/i, 'थ'],
  [/^dh/i, 'ध'],
  [/^ph/i, 'फ'],
  [/^bh/i, 'भ'],
  [/^shh/i, 'ष'],
  [/^sh/i, 'श'],
  [/^ck/i, 'क'],
  [/^qu/i, 'क्व'],
  [/^ce(?=[a-z]|$)/i, 'स'],
  [/^ci/i, 'सि'],
  [/^cy/i, 'स'],
  [/^st/i, 'स्ट'],
  [/^sp/i, 'स्प'],
  [/^sk/i, 'स्क'],
  [/^sl/i, 'स्ल'],
  [/^sm/i, 'स्म'],
  [/^sn/i, 'स्न'],
  [/^sw/i, 'स्व'],
  [/^br/i, 'ब्र'],
  [/^cr/i, 'क्र'],
  [/^dr/i, 'ड्र'],
  [/^fr/i, 'फ्र'],
  [/^gr/i, 'ग्र'],
  [/^pr/i, 'प्र'],
  [/^tr/i, 'ट्र'],
  [/^k/i, 'क'],
  [/^g/i, 'ग'],
  [/^c/i, 'क'],
  [/^j/i, 'ज'],
  [/^t/i, 'ट'],
  [/^d/i, 'ड'],
  [/^n/i, 'न'],
  [/^p/i, 'प'],
  [/^f/i, 'फ'],
  [/^b/i, 'ब'],
  [/^m/i, 'म'],
  [/^y/i, 'य'],
  [/^r/i, 'र'],
  [/^l/i, 'ल'],
  [/^v/i, 'व'],
  [/^w/i, 'व'],
  [/^s/i, 'स'],
  [/^h/i, 'ह'],
  [/^z/i, 'ज़'],
  [/^q/i, 'क'],
  [/^x/i, 'क्स'],
];

const PHONETIC_VOWELS: [RegExp, string][] = [
  [/^aa/i, 'ा'],
  [/^ee/i, 'ी'],
  [/^oo/i, 'ू'],
  [/^ou|^au|^aw/i, 'ॉ'],
  [/^ai|^ay/i, 'े'],
  [/^ea/i, 'ी'],
  [/^ow/i, 'ो'],
  [/^a/i, 'ा'],
  [/^e/i, 'े'],
  [/^i/i, 'ि'],
  [/^o/i, 'ो'],
  [/^u/i, 'ु'],
];

const INITIAL_VOWELS: [RegExp, string][] = [
  [/^aa/i, 'आ'],
  [/^ee/i, 'ई'],
  [/^oo/i, 'ऊ'],
  [/^au|^aw/i, 'ऑ'],
  [/^ai/i, 'ऐ'],
  [/^ou/i, 'आउ'],
  [/^a/i, 'अ'],
  [/^e/i, 'ए'],
  [/^i/i, 'इ'],
  [/^o/i, 'ओ'],
  [/^u/i, 'उ'],
];

/**
 * Phonetically transliterates a single unfamiliar English word into clean Devanagari,
 * collapsing doubled English consonants and suppressing trailing silent 'e'.
 */
export function transliterateWord(word: string): string {
  if (!word) return '';
  let str = word
    .toLowerCase()
    .replace(/([bcdfgjklmnpqrstvwxz])\1+/g, '$1')
    .replace(/tion$/i, 'शन')
    .replace(/([bcdfghjklmnpqrstvwxz])e$/i, '$1');

  let result = '';
  let isStart = true;

  while (str.length > 0) {
    if (/^[\u0900-\u097F]/.test(str)) {
      result += str[0];
      str = str.slice(1);
      isStart = false;
      continue;
    }

    if (isStart) {
      let matchedVowel = false;
      for (const [re, dev] of INITIAL_VOWELS) {
        const m = str.match(re);
        if (m) {
          result += dev;
          str = str.slice(m[0].length);
          isStart = false;
          matchedVowel = true;
          break;
        }
      }
      if (matchedVowel) continue;
    }

    let matchedConsonant = false;
    for (const [re, dev] of PHONETIC_CONSONANTS) {
      const m = str.match(re);
      if (m) {
        result += dev;
        str = str.slice(m[0].length);
        isStart = false;
        matchedConsonant = true;

        for (const [vre, vdev] of PHONETIC_VOWELS) {
          const vm = str.match(vre);
          if (vm) {
            result += vdev;
            str = str.slice(vm[0].length);
            break;
          }
        }
        break;
      }
    }
    if (matchedConsonant) continue;

    str = str.slice(1);
  }

  return result || word;
}

/**
 * Suggests an authoritative Hindi display name for a given English master-data name.
 * 
 * Rules:
 * - Proper names (vendor, person) are strictly preserved verbatim.
 * - Exact compound matches are prioritized.
 * - Token-based dictionary lookup is executed for multi-word phrases.
 * - Fallback phonetic transliteration is used for unknown words.
 * - Trailing POS tags like [D], [T] are cleaned up gracefully.
 */
export function suggestHindiName(
  englishName: string,
  entityType: MasterEntityType = 'general'
): HindiSuggestionResult {
  if (!englishName || !englishName.trim()) {
    return { suggestion: '', isTransliterated: false, confidence: 'high' };
  }

  const cleanRaw = englishName.trim();

  // 1. Strict Proper Name preservation (Vendors & People)
  if (entityType === 'vendor' || entityType === 'person') {
    return {
      suggestion: cleanRaw,
      isTransliterated: false,
      confidence: 'verbatim',
    };
  }

  // 2. Strip trailing POS service tags for name suggestion: e.g. "Dal Makhani [D]" -> "Dal Makhani"
  const cleanDisplay = cleanRaw
    .replace(/\s*\[(?:d|t|delivery)\]\s*$/i, '')
    .trim();

  const lowerDisplay = cleanDisplay.toLowerCase();

  // 3. Exact Compound Phrase Match
  if (EXACT_PHRASE_DICTIONARY[lowerDisplay]) {
    return {
      suggestion: EXACT_PHRASE_DICTIONARY[lowerDisplay],
      isTransliterated: false,
      confidence: 'high',
    };
  }

  // Also check without trailing tags or brackets
  const baseWithoutBrackets = lowerDisplay.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  if (EXACT_PHRASE_DICTIONARY[baseWithoutBrackets]) {
    return {
      suggestion: EXACT_PHRASE_DICTIONARY[baseWithoutBrackets],
      isTransliterated: false,
      confidence: 'high',
    };
  }

  // 4. Token-by-token Translation & Transliteration
  // Split preserving delimiters like &, /, -
  const tokens = cleanDisplay.split(/(\s+|&|\/|-)/);
  const translatedTokens: string[] = [];
  let usedTransliteration = false;

  for (const token of tokens) {
    if (!token || /^\s+$/.test(token)) {
      translatedTokens.push(token);
      continue;
    }

    const trimmedLower = token.toLowerCase();

    // Check delimiters
    if (trimmedLower === '&' || trimmedLower === 'and') {
      translatedTokens.push('और');
      continue;
    }
    if (trimmedLower === '/') {
      translatedTokens.push('/');
      continue;
    }
    if (trimmedLower === '-') {
      translatedTokens.push('-');
      continue;
    }

    // Check word dictionary
    if (WORD_DICTIONARY[trimmedLower]) {
      translatedTokens.push(WORD_DICTIONARY[trimmedLower]);
      continue;
    }

    // Strip outer punctuation for dictionary lookup while preserving wrapper parens
    const parenMatch = token.match(/^([("'\[{]*)(.+?)([)"'\]}.,:;!?]*)$/);
    const leadPunct = parenMatch?.[1] || '';
    const coreRaw = parenMatch?.[2] || token;
    const tailPunct = parenMatch?.[3] || '';
    const cleanWord = coreRaw.toLowerCase().replace(/[^a-z0-9\u0900-\u097F]/g, '');

    // Pure numbers stay numeric
    if (/^[0-9]+(\.[0-9]+)?$/.test(cleanWord)) {
      translatedTokens.push(`${leadPunct}${coreRaw}${tailPunct}`);
      continue;
    }

    if (WORD_DICTIONARY[cleanWord]) {
      translatedTokens.push(`${leadPunct}${WORD_DICTIONARY[cleanWord]}${tailPunct}`);
      continue;
    }

    // Preserve unknown uppercase acronyms/codes (e.g., MDH, KFC, SKU, KOT)
    if (/^[A-Z0-9]{2,6}$/.test(coreRaw)) {
      translatedTokens.push(`${leadPunct}${coreRaw}${tailPunct}`);
      continue;
    }

    // Transliterate unfamiliar word (preserving parentheses/punctuation cleanly)
    const transliterated = transliterateWord(cleanWord);
    translatedTokens.push(`${leadPunct}${transliterated}${tailPunct}`);
    usedTransliteration = true;
  }

  const suggestion = translatedTokens.join('').replace(/\s+/g, ' ').trim();

  return {
    suggestion: suggestion || cleanDisplay,
    isTransliterated: usedTransliteration,
    confidence: usedTransliteration ? 'medium' : 'high',
  };
}

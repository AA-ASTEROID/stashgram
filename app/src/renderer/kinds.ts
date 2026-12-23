import { File, FileArchive, FileImage, FileMusic, FileText, FileVideo } from 'lucide-react'

/** File types, with the icon and colour (see style.css) each one gets. The last entry matches everything. */
export const KINDS = [
  { id: 'image', label: 'Images', icon: FileImage, test: /\.(jpe?g|png|gif|webp|heic|avif|svg|bmp|tiff?|psd|raw)$/i },
  { id: 'video', label: 'Videos', icon: FileVideo, test: /\.(mp4|mov|mkv|avi|webm|m4v)$/i },
  { id: 'audio', label: 'Audio', icon: FileMusic, test: /\.(mp3|wav|flac|m4a|ogg|aac|aiff?|flp|mid)$/i },
  { id: 'doc', label: 'Documents', icon: FileText, test: /\.(txt|md|pdf|docx?|rtf|odt|xlsx?|csv|pptx?|epub)$/i },
  { id: 'archive', label: 'Archives', icon: FileArchive, test: /\.(zip|rar|7z|tar|gz|dmg|iso)$/i },
  { id: 'other', label: 'Other', icon: File, test: /(?:)/ },
]
export const kindOf = (name: string) => KINDS.find((k) => k.test.test(name))!

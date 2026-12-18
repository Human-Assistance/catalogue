const API=window.IG_CONFIG.API_BASE.replace(/\/$/,"");document.getElementById("year").textContent=new Date().getFullYear();
const nav=document.querySelector(".menu");nav?.addEventListener("click",()=>document.querySelector(".topbar nav").classList.toggle("show"));
const grid=document.getElementById("galleryGrid"),lb=document.getElementById("lightbox"),lbImg=document.getElementById("lightboxImage");let zoom=1;
function openLightbox(src){lbImg.src=src;zoom=1;lbImg.style.transform="scale(1)";lb.classList.add("open");lb.setAttribute("aria-hidden","false")}
function closeLightbox(){lb.classList.remove("open");lb.setAttribute("aria-hidden","true");lbImg.src=""}
document.querySelector(".close-lightbox").onclick=closeLightbox;
document.querySelector(".zoom-in").onclick=()=>{zoom=Math.min(zoom+.25,4);lbImg.style.transform=`scale(${zoom})`};
document.querySelector(".zoom-out").onclick=()=>{zoom=Math.max(zoom-.25,1);lbImg.style.transform=`scale(${zoom})`};
lb.addEventListener("click",e=>{if(e.target===lb)closeLightbox()});
document.addEventListener("keydown",e=>{if(e.key==="Escape")closeLightbox()});
lbImg.addEventListener("wheel",e=>{e.preventDefault();zoom=Math.max(1,Math.min(4,zoom+(e.deltaY<0?.15:-.15)));lbImg.style.transform=`scale(${zoom})`},{passive:false});
async function loadGallery(){try{const r=await fetch(`${API}/api/files`);if(!r.ok)throw Error();const files=await r.json();if(!files.length)return;grid.innerHTML="";files.forEach(f=>{if(f.mimeType?.startsWith("image/")){const b=document.createElement("button");b.className="gallery-tile";b.type="button";const img=document.createElement("img");img.loading="lazy";img.alt=f.name;img.src=`${API}/api/files/${encodeURIComponent(f.id)}/preview`;const s=document.createElement("span");s.textContent=f.name;b.append(img,s);b.onclick=()=>openLightbox(img.src);grid.append(b)}else if(f.mimeType==="application/pdf"){const a=document.createElement("a");a.className="gallery-tile";a.style.display="grid";a.style.placeItems="center";a.style.padding="25px";a.style.color="#333";a.href=`${API}/api/files/${encodeURIComponent(f.id)}/preview#toolbar=0&navpanes=0`;a.target="_blank";a.rel="noopener";a.textContent="▤  "+f.name+"  ·  View PDF";grid.append(a)}})}catch(e){grid.innerHTML='<div class="empty-state">The project gallery is being prepared. Please check back soon.</div>'}}
loadGallery();